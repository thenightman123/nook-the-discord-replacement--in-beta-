const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret, defineString } = require("firebase-functions/params");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, Timestamp, FieldValue } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");
const crypto = require("node:crypto");

initializeApp();
const db = getFirestore();
const RESEND_API_KEY = defineSecret("RESEND_API_KEY");
const CODE_HMAC_SECRET = defineSecret("CODE_HMAC_SECRET");
const EMAIL_FROM = defineString("EMAIL_FROM");

const REGION = "us-central1";
const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_WAIT_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

function cleanEmail(value) {
  if (typeof value !== "string") throw new HttpsError("invalid-argument", "Enter a valid email address.");
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpsError("invalid-argument", "Enter a valid email address.");
  }
  return email;
}
function digest(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}
function codeHash(email, purpose, code) {
  return crypto.createHmac("sha256", CODE_HMAC_SECRET.value())
    .update(email + "|" + purpose + "|" + code).digest("hex");
}
function validPurpose(value) {
  if (value !== "signup" && value !== "login") {
    throw new HttpsError("invalid-argument", "Invalid verification request.");
  }
  return value;
}
function genericSendMessage() {
  return { ok: true, message: "If the address can be used for this request, a code will arrive shortly." };
}

exports.requestEmailCode = onCall(
  { region: REGION, secrets: [RESEND_API_KEY, CODE_HMAC_SECRET], enforceAppCheck: false },
  async (request) => {
    const email = cleanEmail(request.data && request.data.email);
    const purpose = validPurpose(request.data && request.data.purpose);
    const emailId = digest(email);
    const challengeRef = db.collection("emailChallenges").doc(emailId + "_" + purpose);
    const now = Date.now();

    // Keep responses generic so callers cannot probe which addresses have accounts.
    let accountExists = false;
    try { await getAuth().getUserByEmail(email); accountExists = true; }
    catch (e) { if (e.code !== "auth/user-not-found") throw new HttpsError("internal", "Could not process the request."); }
    if ((purpose === "signup" && accountExists) || (purpose === "login" && !accountExists)) return genericSendMessage();

    const ip = String(request.rawRequest && request.rawRequest.ip || "unknown");
    const ipRef = db.collection("emailCodeRateLimits").doc(digest(ip));
    const [challengeSnap, ipSnap] = await Promise.all([challengeRef.get(), ipRef.get()]);
    if (challengeSnap.exists) {
      const lastSent = challengeSnap.get("lastSentAt");
      if (lastSent && now - lastSent.toMillis() < RESEND_WAIT_MS) {
        throw new HttpsError("resource-exhausted", "Please wait a minute before requesting another code.");
      }
    }
    if (ipSnap.exists) {
      const data = ipSnap.data();
      const windowStart = data.windowStart ? data.windowStart.toMillis() : 0;
      if (now - windowStart < 60 * 60 * 1000 && (data.count || 0) >= 10) {
        throw new HttpsError("resource-exhausted", "Too many code requests. Try again later.");
      }
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    const expiresAt = Timestamp.fromMillis(now + CODE_TTL_MS);
    await challengeRef.set({
      email, purpose, codeHash: codeHash(email, purpose, code),
      expiresAt, lastSentAt: Timestamp.fromMillis(now),
      attempts: 0, createdAt: FieldValue.serverTimestamp()
    });
    await ipRef.set({
      windowStart: ipSnap.exists && now - (ipSnap.get("windowStart")?.toMillis() || 0) < 3600000
        ? ipSnap.get("windowStart") : Timestamp.fromMillis(now),
      count: ipSnap.exists && now - (ipSnap.get("windowStart")?.toMillis() || 0) < 3600000
        ? (ipSnap.get("count") || 0) + 1 : 1
    });

    const from = EMAIL_FROM.value();
    if (!from) throw new HttpsError("failed-precondition", "Email sender is not configured yet.");
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + RESEND_API_KEY.value(), "Content-Type": "application/json" },
      body: JSON.stringify({
        from, to: [email], subject: "Your Nook verification code",
        text: "Your Nook verification code is " + code + ". It expires in 10 minutes. If you did not request it, you can ignore this email.",
        html: "<div style=\"font-family:Arial,sans-serif;max-width:480px;margin:auto\"><h1>Nook</h1><p>Your verification code is:</p><p style=\"font-size:32px;font-weight:bold;letter-spacing:8px\">" + code + "</p><p>This code expires in 10 minutes and can only be used once.</p><p>If you did not request it, ignore this email.</p></div>"
      })
    });
    if (!response.ok) {
      console.error("Resend request failed:", response.status, await response.text());
      throw new HttpsError("internal", "Email delivery failed. Check your email service setup.");
    }
    return genericSendMessage();
  }
);

exports.verifyEmailCode = onCall(
  { region: REGION, secrets: [CODE_HMAC_SECRET] },
  async (request) => {
    const email = cleanEmail(request.data && request.data.email);
    const purpose = validPurpose(request.data && request.data.purpose);
    const code = String(request.data && request.data.code || "").trim();
    if (!/^\d{6}$/.test(code)) throw new HttpsError("invalid-argument", "Enter the six-digit code.");
    const ref = db.collection("emailChallenges").doc(digest(email) + "_" + purpose);

    const verificationResult = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return "missing";
      const data = snap.data();
      if (data.expiresAt.toMillis() <= Date.now()) {
        tx.delete(ref);
        return "expired";
      }
      if ((data.attempts || 0) >= MAX_ATTEMPTS) {
        tx.delete(ref);
        return "locked";
      }
      const expected = Buffer.from(data.codeHash, "hex");
      const actual = Buffer.from(codeHash(email, purpose, code), "hex");
      if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
        tx.update(ref, { attempts: (data.attempts || 0) + 1 });
        return "wrong";
      }
      tx.delete(ref);
      return "ok";
    });
    if (verificationResult === "expired") throw new HttpsError("deadline-exceeded", "That code expired. Request a new one.");
    if (verificationResult === "locked") throw new HttpsError("resource-exhausted", "Too many incorrect attempts. Request a new code.");
    if (verificationResult !== "ok") throw new HttpsError("permission-denied", "That code is invalid or incorrect.");
    return { ok: true };
  }
);

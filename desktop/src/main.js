const { app, BrowserWindow, Menu } = require('electron');
const path = require('path');
function createWindow(){
 const win=new BrowserWindow({width:1280,height:820,minWidth:360,minHeight:560,
  title:'Nook',backgroundColor:'#10191b',
  webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});
 win.loadFile(path.join(__dirname,'../../web/index.html'));
}
app.whenReady().then(()=>{createWindow();app.on('activate',()=>{if(BrowserWindow.getAllWindows().length===0)createWindow()});});
app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit()});

// Void Code, preload of a test copy's window (registered by void/desktop/ports.cjs only when VOID_PORT_BASE is set):
// hands the copy's own service ports to the page as window.voidPorts.
const { contextBridge, ipcRenderer } = require('electron')

const ports = ipcRenderer.sendSync('void:ports')
if (ports) contextBridge.exposeInMainWorld('voidPorts', ports)

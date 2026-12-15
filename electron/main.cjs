// Electron shell for SysPilot Reliability.
// Local-first maintenance tool with a React UI. The renderer stays sandboxed;
// only narrow, named IPC surfaces are exposed through the preload bridge.
const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

function dataFile() {
  return path.join(app.getPath('userData'), 'syspilot-data.json')
}

function readData() {
  try {
    const raw = fs.readFileSync(dataFile(), 'utf8')
    return raw ? JSON.parse(raw) : null
  } catch (error) {
    if (error && error.code !== 'ENOENT') console.error('[sp:storage] load failed:', error)
    return null
  }
}

function writeData(data) {
  const file = dataFile()
  const temp = `${file}.tmp`
  const payload = JSON.stringify(data)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(temp, payload, 'utf8')
  try {
    fs.renameSync(temp, file)
  } catch (renameError) {
    console.warn('[sp:storage] atomic replace unavailable; using direct write:', renameError.message)
    fs.writeFileSync(file, payload, 'utf8')
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      /* best effort */
    }
  }
}

function clearData() {
  try {
    fs.rmSync(dataFile(), { force: true })
  } catch {
    /* best effort */
  }
  try {
    fs.rmSync(`${dataFile()}.tmp`, { force: true })
  } catch {
    /* best effort */
  }
}

function osKind() {
  if (process.platform === 'win32') return 'windows'
  if (process.platform === 'darwin') return 'macos'
  if (process.platform === 'linux') return 'linux'
  return 'unknown'
}

function systemInfo() {
  const total = os.totalmem()
  const free = os.freemem()
  const round = (bytes) => Math.round((bytes / 1024 ** 3) * 10) / 10
  return {
    os: osKind(),
    arch: process.arch === 'x64' ? 'x64' : process.arch === 'arm64' ? 'arm64' : 'unknown',
    platformVersion: `${os.type()} ${os.release()}`,
    cpuCount: os.cpus().length,
    totalMemoryGb: round(total),
    freeMemoryGb: round(free),
    uptimeSeconds: Math.round(os.uptime()),
  }
}

function diskUsage() {
  try {
    const folder = app.getPath('userData')
    const stats = fs.statfsSync(folder)
    return {
      path: folder,
      total: stats.bsize * stats.blocks,
      free: stats.bsize * stats.bfree,
      available: stats.bsize * stats.bavail,
    }
  } catch (error) {
    console.error('[sp:disk] statfs failed:', error)
    return null
  }
}

function networkInterfaces() {
  try {
    return Object.keys(os.networkInterfaces())
  } catch (error) {
    console.error('[sp:network] interfaces failed:', error)
    return []
  }
}

function registerIpc() {
  ipcMain.on('sp:load', (event) => {
    event.returnValue = readData()
  })
  ipcMain.on('sp:save', (event, data) => {
    try {
      writeData(data)
      event.returnValue = true
    } catch (error) {
      console.error('[sp:storage] save failed:', error)
      event.returnValue = false
    }
  })
  ipcMain.on('sp:clear', (event) => {
    clearData()
    event.returnValue = true
  })
  ipcMain.handle('sp:system-info', () => systemInfo())
  ipcMain.handle('sp:disk-usage', () => diskUsage())
  ipcMain.handle('sp:network-interfaces', () => networkInterfaces())
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 620,
    title: 'SysPilot Reliability',
    backgroundColor: '#0d1117',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  window.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  window.once('ready-to-show', () => window.show())
}

app.whenReady().then(() => {
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

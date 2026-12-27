// The Windows voices (plan 7.2 "TTS Windows lokal"): speaks text to a WAV file through PowerShell. Nothing to download
// and nothing leaves the PC. The modern voices (Windows.Media.SpeechSynthesis, "OneCore": Katja, Stefan, Hedda on a
// German Windows) come first; the older desktop voices (System.Speech, SAPI) are the fallback for a Windows without
// WinRT in PowerShell. Off Windows there is no system voice; the T3 voice model still works there.
//
// The script is written once to <dir>/say.ps1 and started with -File, the text goes through a UTF-8 file (never on
// the command line), and the run is killed after a timeout.
import fs from 'node:fs'
import path from 'node:path'
import { spawn as nodeSpawn } from 'node:child_process'

export const SAY_PS1 = String.raw`param(
  [ValidateSet('say', 'list')][string]$Mode = 'say',
  [string]$TextFile = '',
  [string]$OutFile = '',
  [string]$Voice = '',
  [string]$Lang = '',
  [double]$Rate = 1.0
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function Get-OneCore {
  $null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  return [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices
}

function Get-Sapi {
  Add-Type -AssemblyName System.Speech
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  try { return @($s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo }) } finally { $s.Dispose() }
}

function Wait-Op($op, [Type]$type) {
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`' + String.raw`1'
  } | Select-Object -First 1
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  return $task.GetAwaiter().GetResult()
}

if ($Mode -eq 'list') {
  $out = @()
  try { foreach ($v in Get-OneCore) { $out += [pscustomobject]@{ name = $v.DisplayName; lang = $v.Language; gender = [string]$v.Gender; engine = 'onecore' } } } catch {}
  try { foreach ($v in Get-Sapi) { $out += [pscustomobject]@{ name = $v.Name; lang = $v.Culture.Name; gender = [string]$v.Gender; engine = 'sapi' } } } catch {}
  ConvertTo-Json -InputObject @($out) -Compress
  exit 0
}

$text = [IO.File]::ReadAllText($TextFile, [Text.Encoding]::UTF8)
$used = $null
try {
  $all = Get-OneCore
  $v = $all | Where-Object { $_.DisplayName -eq $Voice } | Select-Object -First 1
  if (-not $v -and $Lang) { $v = $all | Where-Object { $_.Language -like "$Lang*" } | Select-Object -First 1 }
  if (-not $v -and $Voice) { throw "no OneCore voice $Voice" }
  $s = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
  if ($v) { $s.Voice = $v }
  try { $s.Options.SpeakingRate = [Math]::Max(0.5, [Math]::Min(3.0, $Rate)) } catch {}
  $stream = Wait-Op ($s.SynthesizeTextToStreamAsync($text)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  $size = [uint32]$stream.Size
  $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
  $null = Wait-Op ($reader.LoadAsync($size)) ([uint32])
  $bytes = New-Object byte[] $size
  $reader.ReadBytes($bytes)
  [IO.File]::WriteAllBytes($OutFile, $bytes)
  $used = $s.Voice.DisplayName
} catch {
  $oneCoreError = $_.Exception.Message
  Add-Type -AssemblyName System.Speech
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  try {
    $voices = @($s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo })
    $v = $voices | Where-Object { $_.Name -eq $Voice } | Select-Object -First 1
    if (-not $v -and $Lang) { $v = $voices | Where-Object { $_.Culture.Name -like "$Lang*" } | Select-Object -First 1 }
    if ($v) { $s.SelectVoice($v.Name) }
    $s.Rate = [int][Math]::Max(-10, [Math]::Min(10, [Math]::Round(($Rate - 1) * 10)))
    $s.SetOutputToWaveFile($OutFile)
    $s.Speak($text)
    $used = $s.Voice.Name
  } finally { $s.Dispose() }
}
ConvertTo-Json -InputObject ([pscustomobject]@{ voice = $used }) -Compress
`

/** Where PowerShell lives; spawning by name would let a powershell.exe in the working folder win. */
export function powershellPath(env = process.env) {
  const root = env.SystemRoot || env.windir || 'C:\\Windows'
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/** The JSON PowerShell printed: its last line that starts like JSON (warnings and progress come on lines of their own). */
const jsonLine = raw => raw.split(/\r?\n/).map(l => l.trim()).filter(l => /^[[{]/.test(l)).at(-1) ?? ''

export function systemVoiceSupported(platform = process.platform) {
  return platform === 'win32'
}

/**
 * @param {{ dir: string, spawn?: typeof nodeSpawn, platform?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number, log?: (level: string, msg: string) => void }} o
 *   dir: a folder of Void Code's own (data/voice) for the script and the temporary text files
 */
export function createSystemVoice({ dir, spawn = nodeSpawn, platform = process.platform, env = process.env, timeoutMs = 60_000, log = () => {} } = {}) {
  if (!dir) throw new TypeError('systemvoice: dir required')
  const supported = systemVoiceSupported(platform)
  let voicesCache = null // { at, list }

  function script() {
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'say.ps1')
    let current = null
    try {
      current = fs.readFileSync(file, 'utf8')
    } catch {}
    // A BOM makes Windows PowerShell read the file as UTF-8 (it is ASCII today, but stays safe if that changes).
    if (current !== '\ufeff' + SAY_PS1) fs.writeFileSync(file, '\ufeff' + SAY_PS1, 'utf8')
    return file
  }

  function run(args, { timeout = timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      let child
      try {
        child = spawn(powershellPath(env), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script(), ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (error) {
        reject(error)
        return
      }
      let out = ''
      let err = ''
      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {}
        reject(new Error('the Windows voice took too long'))
      }, timeout)
      child.stdout?.on('data', d => { out += d })
      child.stderr?.on('data', d => { err += d })
      child.on('error', error => {
        clearTimeout(timer)
        reject(error)
      })
      child.on('close', code => {
        clearTimeout(timer)
        if (code === 0) resolve(out.trim())
        else reject(new Error(`PowerShell exited ${code}: ${err.trim().split(/\r?\n/)[0]?.slice(0, 200) ?? ''}`))
      })
    })
  }

  return {
    supported,

    /** The installed voices, cached for 10 minutes: [{ name, lang, gender, engine: 'onecore'|'sapi' }]. */
    async voices({ fresh = false } = {}) {
      if (!supported) return []
      if (!fresh && voicesCache && Date.now() - voicesCache.at < 10 * 60_000) return voicesCache.list
      const raw = await run(['-Mode', 'list'], { timeout: 30_000 })
      let list = []
      try {
        const parsed = JSON.parse(jsonLine(raw))
        list = (Array.isArray(parsed) ? parsed : [parsed]).filter(v => v?.name).map(v => ({ name: String(v.name), lang: String(v.lang ?? ''), gender: String(v.gender ?? ''), engine: v.engine === 'sapi' ? 'sapi' : 'onecore' }))
      } catch (error) {
        log('warn', `system voice: could not read the voice list: ${error?.message ?? error}`)
      }
      voicesCache = { at: Date.now(), list }
      return list
    },

    /**
     * Speaks `text` into a WAV file.
     * @param {string} text
     * @param {{ voice?: string, lang?: string, rate?: number, outFile: string }} o
     * @returns {Promise<{ file: string, voice: string|null }>}
     */
    async say(text, { voice = '', lang = '', rate = 1, outFile }) {
      if (!supported) throw new Error('no system voice on this platform')
      if (!outFile) throw new TypeError('systemvoice.say: outFile required')
      fs.mkdirSync(path.dirname(outFile), { recursive: true })
      const textFile = `${outFile}.txt`
      fs.writeFileSync(textFile, String(text), 'utf8')
      try {
        const raw = await run(['-Mode', 'say', '-TextFile', textFile, '-OutFile', outFile, '-Voice', String(voice ?? ''), '-Lang', String(lang ?? ''), '-Rate', String(Number(rate) || 1)])
        let used = null
        try {
          used = JSON.parse(jsonLine(raw))?.voice ?? null
        } catch {}
        if (!fs.existsSync(outFile) || fs.statSync(outFile).size < 64) throw new Error('the Windows voice wrote no audio')
        return { file: outFile, voice: used }
      } finally {
        try {
          // Not rmSync: in Node 24.13 it silently leaves files whose path has an umlaut.
          fs.unlinkSync(textFile)
        } catch {}
      }
    },
  }
}

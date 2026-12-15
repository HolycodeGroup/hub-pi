// HH-609 — model keys in the operating system's credential store: macOS Keychain (`security`),
// Windows Credential Manager (Windows PowerShell's PasswordVault) and the Linux Secret Service
// (`secret-tool`). A key reaches the store on standard input, never on a command line; Pi reads it
// back at start through a `!command` credential in its auth.json (Pi runs the command when the key is
// first needed and keeps the answer in memory only). Each tool is started without a shell.
import { spawn } from 'node:child_process';

/** The service every key is stored under; the account is the provider id. */
export const KEYCHAIN_SERVICE = 'holycode-hub-pi';
const RUN_TIMEOUT_MS = 15_000;

/** Runs one program without a shell, `input` on its standard input. Never rejects. */
export type Runner = (command: string, args: readonly string[], input?: string) => Promise<{ code: number; stdout: string }>;

/**
 * HH-1179 — a store's outcome: STORED (read back exactly), REFUSED (the store command failed, so any
 * earlier entry is untouched) or UNVERIFIED (the store ran but the read-back differed: the entry may
 * have been replaced).
 */
export type KeychainStore = 'STORED' | 'REFUSED' | 'UNVERIFIED';

export interface Keychain {
  /** The store's name, for the developer's line ("the macOS Keychain"). */
  readonly name: string;
  /** Stores the key and reads it back; STORED only when the store holds exactly this key. */
  store(provider: string, key: string): Promise<KeychainStore>;
  /** The command (without Pi's leading `!`) that prints the stored key. */
  readCommand(provider: string): string;
  /** Deletes the provider's key; true when one was deleted. */
  remove(provider: string): Promise<boolean>;
}

/** A provider id safe to place in a command Pi runs through a shell. */
export function validProviderId(provider: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(provider);
}

/**
 * A key a provider can issue: printable, no spaces, quotes or backslashes, and no leading `!` (Pi
 * would run a stored key that starts with one as a command).
 */
export function validKey(key: string): boolean {
  return /^[\x21-\x7e]{8,512}$/.test(key) && !/["'\\`$]/.test(key) && !key.startsWith('!');
}

export const spawnRunner: Runner = (command, args, input) =>
  new Promise((resolve) => {
    let stdout = '';
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout });
    };
    const child = spawn(command, [...args], { stdio: ['pipe', 'pipe', 'ignore'], shell: false, windowsHide: true });
    const timer = setTimeout(() => {
      child.kill();
      finish(124);
    }, RUN_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.on('error', () => finish(127));
    child.on('close', (code) => finish(code ?? 1));
    child.stdin.on('error', () => undefined);
    child.stdin.end(input ?? '');
  });

/** Stores, then reads back through the same command Pi will run. */
async function storeAndCheck(run: Runner, store: () => Promise<{ code: number }>, read: readonly string[], key: string): Promise<KeychainStore> {
  if ((await store()).code !== 0) return 'REFUSED';
  const [command, ...args] = read;
  const back = await run(command as string, args);
  return back.code === 0 && back.stdout.trim() === key ? 'STORED' : 'UNVERIFIED';
}

function macKeychain(run: Runner): Keychain {
  const read = (p: string) => ['security', 'find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', p, '-w'];
  return {
    name: 'the macOS Keychain',
    // `security -i` reads its command from standard input, so the key is never an argument of a process.
    store: (p, key) => storeAndCheck(run, () => run('security', ['-i'], `add-generic-password -U -s "${KEYCHAIN_SERVICE}" -a "${p}" -l "Holycode Hub Pi: ${p}" -w "${key}"\n`), read(p), key),
    readCommand: (p) => read(p).join(' '),
    remove: async (p) => (await run('security', ['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', p])).code === 0,
  };
}

function linuxSecretService(run: Runner): Keychain {
  const read = (p: string) => ['secret-tool', 'lookup', 'service', KEYCHAIN_SERVICE, 'account', p];
  return {
    name: 'the Secret Service keyring',
    store: (p, key) => storeAndCheck(run, () => run('secret-tool', ['store', `--label=Holycode Hub Pi: ${p}`, 'service', KEYCHAIN_SERVICE, 'account', p], key), read(p), key),
    readCommand: (p) => read(p).join(' '),
    remove: async (p) => {
      // `secret-tool clear` answers 0 whether or not a key was there: look first.
      if ((await run(read(p)[0] as string, read(p).slice(1))).code !== 0) return false;
      return (await run('secret-tool', ['clear', 'service', KEYCHAIN_SERVICE, 'account', p])).code === 0;
    },
  };
}

/** Windows PowerShell 5.1 (always installed) reaches the Credential Manager through PasswordVault. */
const VAULT = '[void][Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime];$v=New-Object Windows.Security.Credentials.PasswordVault;';

/** `-EncodedCommand` needs no quoting in any shell: UTF-16LE, base64. */
function encoded(script: string): string[] {
  return ['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}

function windowsCredentialManager(run: Runner): Keychain {
  const read = (p: string) => encoded(`${VAULT}$c=$v.Retrieve('${KEYCHAIN_SERVICE}','${p}');$c.RetrievePassword();[Console]::Out.Write($c.Password)`);
  const remove = (p: string) => encoded(`${VAULT}$v.Remove($v.Retrieve('${KEYCHAIN_SERVICE}','${p}'))`);
  const store = (p: string) =>
    encoded(`${VAULT}$k=[Console]::In.ReadToEnd().Trim();try{$v.Remove($v.Retrieve('${KEYCHAIN_SERVICE}','${p}'))}catch{};$v.Add((New-Object Windows.Security.Credentials.PasswordCredential('${KEYCHAIN_SERVICE}','${p}',$k)))`);
  return {
    name: 'the Windows Credential Manager',
    store: (p, key) => {
      const [command, ...args] = store(p);
      return storeAndCheck(run, () => run(command as string, args, key), read(p), key);
    },
    readCommand: (p) => read(p).join(' '),
    remove: async (p) => {
      const [command, ...args] = remove(p);
      return (await run(command as string, args)).code === 0;
    },
  };
}

/** The credential store of this platform; null where there is none to try. */
export function keychainFor(platform: NodeJS.Platform, run: Runner = spawnRunner): Keychain | null {
  if (platform === 'darwin') return macKeychain(run);
  if (platform === 'win32') return windowsCredentialManager(run);
  if (platform === 'linux') return linuxSecretService(run);
  return null;
}

/** HH-1179 — whether this Linux is WSL, where the Windows Credential Manager cannot be reached. */
export function isWsl(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.WSL_DISTRO_NAME !== undefined || env.WSL_INTEROP !== undefined;
}

/**
 * HH-1179 — why no keychain took the key and how to make one work on this platform, for the question
 * before a key goes to Pi's credential file and for the line when nothing was stored.
 */
export function keychainHint(platform: NodeJS.Platform, wsl: boolean): string {
  const again = 'then run /holycode-hub:models add again.';
  if (platform === 'darwin') return `The macOS Keychain did not take the key (it should work here): unlock your login keychain (security unlock-keychain), ${again}`;
  if (platform === 'win32') return `The Windows Credential Manager did not take the key (it should work here): check that Windows PowerShell (powershell.exe) runs for your account, ${again}`;
  if (platform === 'linux' && wsl) {
    return `WSL cannot reach the Windows Credential Manager. To use a keychain, install secret-tool (libsecret-tools on Debian/Ubuntu) and run a Secret Service such as gnome-keyring inside WSL, unlocked, ${again}`;
  }
  if (platform === 'linux') return `No Secret Service keyring answered. To use one, install secret-tool (libsecret-tools on Debian/Ubuntu, libsecret on Fedora/Arch) and run a Secret Service such as gnome-keyring, unlocked in this session, ${again}`;
  return `Pi has no system keychain on ${platform}.`;
}

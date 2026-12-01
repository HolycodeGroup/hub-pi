// HH-609 — a hidden key prompt for /holycode-hub:models add. Pi's `ctx.ui.input` echoes what is
// typed and Pi offers extensions no secret input, so this small component (`ctx.ui.custom`) shows one
// dot per character and keeps the key in memory only until it is handed to the keychain.
import type { PiContext, PiCustomComponent } from './pi-types';

const ENTER = new Set(['\r', '\n', '\x1b[13u']);
const CANCEL = new Set(['\x1b', '\x1b[27u', '\x03']);
const BACKSPACE = new Set(['\x7f', '\b', '\x1b[127u']);
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

/** The characters of `text` a key can hold: no control characters (a pasted line break included). */
const printable = (text: string) => [...text].filter((c) => c >= ' ' && c !== '\x7f').join('');

/** The prompt as a TUI component: `done(key)` on Enter, `done(undefined)` on Escape / Ctrl+C. */
export function secretPrompt(title: string, requestRender: () => void, done: (value: string | undefined) => void): PiCustomComponent {
  let value = '';
  return {
    render(width) {
      const dots = '•'.repeat(Math.min(value.length, Math.max(1, width - 20)));
      return [title, `> ${dots}${value.length > 0 ? `  (${value.length} characters)` : ''}`, 'Enter saves · Esc cancels · the key is never shown'];
    },
    invalidate() {},
    handleInput(data) {
      if (ENTER.has(data)) return done(value.trim() === '' ? undefined : value.trim());
      if (CANCEL.has(data)) return done(undefined);
      if (BACKSPACE.has(data)) value = value.slice(0, -1);
      else if (data.startsWith(PASTE_START) || !data.startsWith('\x1b')) {
        // Typed characters or a bracketed paste; any other escape sequence (an arrow key) is ignored.
        value += printable(data.replace(PASTE_START, '').replace(PASTE_END, ''));
      }
      requestRender();
    },
  };
}

/** Asks for a key without showing it; undefined when cancelled or when Pi cannot show the prompt. */
export async function askSecret(ctx: PiContext, title: string): Promise<string | undefined> {
  if (!ctx.hasUI || ctx.ui.custom === undefined) return undefined;
  return ctx.ui.custom<string | undefined>((tui, _theme, _keybindings, done) => secretPrompt(title, () => tui.requestRender(), done));
}

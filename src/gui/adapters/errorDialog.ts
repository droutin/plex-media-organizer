import { dlopen, FFIType } from 'bun:ffi'

const MB_ICONERROR = 0x10
const MB_SETFOREGROUND = 0x10000

/**
 * Shows a Windows error box and blocks the whole process until the user closes it. Where the box cannot
 * open, the reason goes to console.error and the call returns.
 */
export function showErrorDialog(message: string): void {
  try {
    const user32 = dlopen('user32.dll', {
      MessageBoxW: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    })
    user32.symbols.MessageBoxW(null, wide(message), wide('Plex Media Organizer'), MB_ICONERROR | MB_SETFOREGROUND)
  } catch (error) {
    console.error('Chybové okno sa nepodarilo otvoriť.', error)
  }
}

function wide(text: string): Buffer {
  return Buffer.from(`${text}\0`, 'utf16le')
}

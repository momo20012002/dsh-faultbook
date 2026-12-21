/**
 * The desktop shell's file-path bridge.
 *
 * Injected by the app's preload and absent from a plain browser tab: it turns a `File` the browser's own file
 * dialog handed over into the real path the host reads. Without it there is no way to learn a picked file's path,
 * which is why both the path row and the import row ask for it.
 *
 * It lived twice, once in `panel.ts` and once in `features/book-files.ts`, copy for copy -- two modules that need
 * the same four lines about a global the host owns. One definition, so a change to how the bridge is read cannot
 * land in one half and miss the other.
 */
export function desktopBridge(): { pathFor?: (file: File) => string } {
  const win =
    typeof window === 'undefined'
      ? undefined
      : (window as unknown as { __DSH_HOST_PATHS__?: { pathFor?: (file: File) => string } })
  const paths = win?.__DSH_HOST_PATHS__
  return {
    pathFor: typeof paths?.pathFor === 'function' ? (file) => paths.pathFor!(file) : undefined,
  }
}

/** What may be added to the LaTeX that the app installed: a file LaTeX asked for, or `synctex`. Never a path or an option. */
export const LATEX_PART = /^(?:synctex|[A-Za-z0-9][A-Za-z0-9_.-]{0,80}\.(?:sty|cls|bst))$/;

/** The file that is missing, from a message of LaTeX; null if it is something else. */
export function missingPart(message: string): string | null {
  const file = /LaTeX Error: File [`'‘]([^`'’]+)['’] not found/.exec(message)?.[1];
  return file && LATEX_PART.test(file) ? file : null;
}

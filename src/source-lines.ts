/** Keep source positions aligned with Markdown for LF, CRLF and bare CR. */
export function splitSourceLines(content: string): string[] {
  return content.split(/\r\n|[\r\n]/);
}

/**
 * Incremental parser for Server-Sent Events (`text/event-stream`).
 *
 * Network chunks can end anywhere — in the middle of a line, or between the
 * lines of one event — so the parser buffers partial input and only reports an
 * event once its terminating blank line has arrived.
 *
 * Used on the server to read NanoRouter's stream and in the browser to read ours.
 */
export interface SseParser {
  /** Feed the next piece of decoded text. */
  feed(chunk: string): void;
  /** Call once the stream has ended, to flush an unterminated final event. */
  end(): void;
}

export function createSseParser(onData: (data: string) => void): SseParser {
  let buffer = "";
  let dataLines: string[] = [];

  const dispatch = () => {
    if (dataLines.length === 0) return;
    const data = dataLines.join("\n");
    dataLines = [];
    onData(data);
  };

  const readLine = (rawLine: string) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") {
      dispatch();
      return;
    }
    // Comments and the "event:", "id:" and "retry:" fields are not needed here.
    if (!line.startsWith("data:")) return;
    const value = line.slice(5);
    dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
  };

  return {
    feed(chunk) {
      buffer += chunk;

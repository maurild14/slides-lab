/**
 * Every SSE frame emitted by /api/chat has a single data line. Session,
 * usage and error frames may follow the last text chunk.
 */
export async function readChatStream(
  response: Response,
  onEvent: (event: Record<string, unknown>) => void
) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("No response stream");
  const decoder = new TextDecoder();
  let buffer = "";

  function handleLine(line: string) {
    if (!line.startsWith("data: ")) return;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(line.slice(6));
    } catch {
      return;
    }
    onEvent(data);
  }

  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    lines.forEach(handleLine);
    if (done) break;
  }
  if (buffer.trim()) handleLine(buffer);
}

async function send(text: string): Promise<string> {
  return text;
}

export function sendTwice(text: string): void {
  send(text);
  try {
    JSON.parse(text);
  } catch {}
}

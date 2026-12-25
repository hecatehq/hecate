export type TeammateMemoryRequest = {
  action: "add" | "correct" | "forget";
  text: string;
};

// Only the beginning of an operator draft is a request. Never scan quoted
// text, history or tool results, or ask a model to interpret a private draft.
export function teammateMemoryRequest(draft: string): TeammateMemoryRequest | undefined {
  const input = draft.trimStart();
  const command = /^\/(remember|correct|forget)(?::|(?=\s|$))/i.exec(input);
  if (command) {
    const verb = command[1].toLowerCase();
    return {
      action: verb === "remember" ? "add" : verb === "correct" ? "correct" : "forget",
      text: input.slice(command[0].length).trim(),
    };
  }
  const request = input.replace(/^please[,\s]+/i, "");
  const remember = /^remember(?:\s+that(?::|(?=\s|$))|:)/i.exec(request);
  if (remember) return { action: "add", text: request.slice(remember[0].length).trim() };
  const correct = /^(?:actually[,\s]+)?correct that(?=[\s:,—–-]|$)/i.exec(request);
  if (correct)
    return {
      action: "correct",
      text: request
        .slice(correct[0].length)
        .trim()
        .replace(/^[:,—–-]\s*/, ""),
    };
  const forget = /^forget(?=\s|:|$):?/i.exec(request);
  if (forget) return { action: "forget", text: request.slice(forget[0].length).trim() };
  return undefined;
}

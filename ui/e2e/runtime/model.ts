import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";

export const model = "gpt-4o-mini";

type Call = { name: string; args: Record<string, string> };
export type Reply = string | Call;
type Completion = {
  model: string;
  stream?: boolean;
  tools?: Array<{ function: { name: string } }>;
  messages: Array<{ role: string; content: unknown }>;
};

function complete(res: ServerResponse, body: Completion, reply: Reply, id: number) {
  const tool = typeof reply !== "string";
  const message = {
    role: "assistant",
    content: tool ? "" : reply,
    ...(tool && {
      tool_calls: [
        {
          ...(body.stream && { index: 0 }),
          id: "call-" + id,
          type: "function",
          function: { name: reply.name, arguments: JSON.stringify(reply.args) },
        },
      ],
    }),
  };
  const finish = tool ? "tool_calls" : "stop";
  const base = { id: "reply-" + id, model, created: 1 };
  if (body.stream) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const choice of [
      { delta: message, finish_reason: null },
      { delta: {}, finish_reason: finish },
    ]) {
      res.write(
        "data: " +
          JSON.stringify({
            ...base,
            object: "chat.completion.chunk",
            choices: [{ index: 0, ...choice }],
          }) +
          "\n\n",
      );
    }
    res.end("data: [DONE]\n\n");
  } else {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        ...base,
        object: "chat.completion",
        choices: [{ index: 0, message, finish_reason: finish }],
      }),
    );
  }
}

// Only the upstream is scripted. A missing tool or an unexpected model
// request must fail the test, not synthesize a successful conversation.
export async function startModel() {
  const replies: Reply[] = [];
  const calls: Completion[] = [];
  const errors: string[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ object: "list", data: [{ id: model, object: "model" }] }));
      return;
    }
    try {
      if (req.method !== "POST" || req.url !== "/v1/chat/completions")
        throw new Error("Unexpected upstream route: " + req.url);
      let raw = "";
      req.setEncoding("utf8");
      for await (const chunk of req) raw += chunk;
      const body: Completion = JSON.parse(raw);
      if (body.model !== model) throw new Error("Unexpected model: " + body.model);
      const tools = body.tools?.map((t) => t.function.name) ?? [];
      if (tools.includes("hecate_capability_probe")) {
        complete(res, body, { name: "hecate_capability_probe", args: {} }, 0);
        return;
      }
      calls.push(body);
      const reply = replies.shift();
      if (!reply) throw new Error("Unexpected model call " + calls.length);
      if (typeof reply !== "string" && !tools.includes(reply.name))
        throw new Error("Tool was not offered: " + reply.name);
      complete(res, body, reply, calls.length);
    } catch (error) {
      errors.push(String(error));
      res.writeHead(400).end("Unexpected model request");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Missing model address");
  return {
    url: "http://127.0.0.1:" + addr.port,
    calls,
    replies,
    errors,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

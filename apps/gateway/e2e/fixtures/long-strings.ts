// Synthetic payloads with long UNBROKEN strings (no spaces, nothing to wrap on).
// A viewer that lets such a string size its own box widens the page column and, in the
// admin shell, squeezes the sidebar. Used by the viewer-overflow specs (admin + portal).

// Below the JsonTree 512-char cut-off, so the whole string is rendered inline.
export const LONG_VALUE = `session-${"abcdef0123456789".repeat(28)}`;
// A very long KEY, which no value rule can wrap away.
export const LONG_KEY = `key_${"x".repeat(240)}`;

export const LONG_REQUEST_BODY = {
  model: "claude-sonnet-synthetic",
  stream: true,
  metadata: { [LONG_KEY]: "short", token: LONG_VALUE },
  messages: [
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_syn_00",
          content: JSON.stringify({ blob: LONG_VALUE, rows: [LONG_VALUE, LONG_VALUE] }),
        },
      ],
    },
  ],
};

const ev = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export const LONG_SSE = [
  ev("message_start", {
    type: "message_start",
    message: {
      id: "msg_long",
      type: "message",
      role: "assistant",
      model: "m",
      content: [],
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  }),
  ev("content_block_start", {
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  }),
  ev("content_block_delta", {
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text: LONG_VALUE },
  }),
  ev("content_block_stop", { type: "content_block_stop", index: 0 }),
  ev("message_delta", {
    type: "message_delta",
    delta: { stop_reason: "end_turn" },
    usage: { output_tokens: 2 },
  }),
  ev("message_stop", { type: "message_stop" }),
].join("");

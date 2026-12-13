export const referenceTool = {
  description:
    "Local offline art reference library. Use {op:'help'} for examples. Begin with overview or find. Scan a small authorized source scope only when needed. Images are opt-in. No Aseprite required.",
  inputSchema: {
    additionalProperties: false,
    properties: {
      action: { type: "string" },
      library: { type: "string" },
      limit: { type: "integer" },
      match: { type: "string" },
      offset: { type: "integer" },
      op: {
        enum: [
          "help",
          "overview",
          "scan",
          "find",
          "inspect",
          "clearCache",
          "tag",
          "lessons",
          "learn",
          "todo",
          "export",
        ],
        type: "string",
      },
      options: { additionalProperties: true, type: "object" },
      project: { type: "string" },
      scope: { type: "string" },
    },
    required: ["op"],
    type: "object",
  },
  name: "reference",
};

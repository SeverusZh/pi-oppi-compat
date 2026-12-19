export default function companionExtension(pi) {
  pi.registerCommand("companion", {
    description: "Orca companion extension probe",
    handler: async (_args, ctx) => ctx.ui?.notify("companion-ready"),
  });
  pi.registerTool({
    name: "companion_probe",
    label: "Companion Probe",
    description: "Companion extension tool for multi -e loading verification",
    parameters: { type: "object", properties: {} },
    async execute() {
      return { content: [{ type: "text", text: "companion-ok" }] };
    },
  });
}

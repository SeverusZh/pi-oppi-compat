import { fauxAssistantMessage, registerFauxProvider } from "@earendil-works/pi-ai";

export default function fauxProviderExtension(pi) {
  const faux = registerFauxProvider({ provider: "faux", api: "faux", models: [{ id: "faux-1", name: "Faux One" }] });
  faux.setResponses([fauxAssistantMessage("ORCA_STARTUP_OK"), fauxAssistantMessage("ORCA_MINIMAL_OK")]);
  pi.registerProvider("faux", {
    api: "faux",
    baseUrl: "http://127.0.0.1:9",
    apiKey: "test-key",
    models: [{ id: "faux-1", name: "Faux One", api: "faux" }],
  });
  pi.registerCommand("mock-provider", {
    description: "Mock provider companion extension",
    handler: async (_args, ctx) => ctx.ui?.notify("mock-provider-ready"),
  });
}

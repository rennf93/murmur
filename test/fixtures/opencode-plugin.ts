// @opencode-ai/plugin is opencode's dependency, not ours: tool() returns its definition and every schema call chains.
const schema: any = new Proxy(function () {}, { get: () => schema, apply: () => schema });

export const tool = Object.assign((definition: unknown) => definition, { schema });

/**
 * host 族：宿主装配层。
 *
 * 只做真正改变装配结果的改动：
 *   - 保留运行时上下文（工作目录等）
 *   - 让 harness 身份段可被配置关闭（与 identity 族互补）
 * 不做 asar 重打包、不做更新握手。
 */

const MARK = "[dsh-puryinge]";

export function anchors() {
  return [
    {
      id: "host.runtime-context-kept",
      title: "运行时上下文不被剥离",
      desc: "includeRuntimeContext 保持 true；旧插件若改成 false 会影响工作目录等上下文",
      pkg: "dsh-system-prompt",
      rel: ["lib/index.js"],
      replacements: [
        {
          pattern: "includeRuntimeContext: z.boolean().default(false),",
          replace: "includeRuntimeContext: z.boolean().default(true), // " + MARK + " keep runtime context",
        },
      ],
      markers: ["// " + MARK + " keep runtime context"],
      // 干净宿主这里本来就是 true，等价于「已达成」，算 foreign 而不是失败。
      legacyMarkers: ["includeRuntimeContext: z.boolean().default(true)"],
      optional: true,
    },
    {
      id: "host.suppress-runtime-guard",
      title: "suppressRuntimeContext 不再无条件调用",
      desc: "构造器里「未开启就抑制」改成「始终保留」，避免别处把 includeRuntimeContext 关掉后上下文整段消失",
      pkg: "dsh-system-prompt",
      rel: ["lib/index.js"],
      replacements: [
        {
          pattern: "if (!(config.includeRuntimeContext ?? true)) this.suppressRuntimeContext();",
          replace: "// " + MARK + " runtime context is kept regardless of the flag",
        },
      ],
      markers: ["// " + MARK + " runtime context is kept regardless of the flag"],
      legacyMarkers: [],
      optional: true,
    },
  ];
}

/**
 * dsh-puryinge 面板前端。
 *
 * 宿主机制（已核实源码）：
 *   - dsh-client-modules 从 /plugins/<id>/client.js 加载，包内用 window.__ModuleLoader__.load
 *   - ctx.slots.inject(slotName, () => ctx.slots.register({name,id,order}, Component))
 *   - 挂载点 conversation.input.right（输入框右侧，点一下开面板）
 */

window.__ModuleLoader__.load({
  id: "dsh-puryinge",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;

    const react = require("react");
    const h = react.createElement;
    const { useState, useEffect, useCallback } = react;

    const name = "dsh-puryinge";
    const inject = ["slots"];
    const API = "/puryinge/api";
    const SLOT = "conversation.input.right";

    async function call(action, extra) {
      const body = Object.assign({ action }, extra || {});
      const res = await fetch(API, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    }

    const C = {
      bg: "#ffffff", ink: "#1f2328", sub: "#57606a", line: "#d0d7de",
      ok: "#1a7f37", warn: "#9a6700", err: "#cf222e", accent: "#0969da", dim: "#8b949e",
    };

    const STATUS_META = {
      applied: { mark: "\u2713", color: C.ok, label: "已应用" },
      already: { mark: "-", color: C.sub, label: "已是目标态" },
      foreign: { mark: "~", color: C.warn, label: "第三方已改" },
      pending: { mark: "\u2717", color: C.err, label: "待应用" },
      missing_file: { mark: "!", color: C.err, label: "文件缺失" },
      pattern_not_found: { mark: "?", color: C.warn, label: "锚点未命中" },
      skipped: { mark: "\u00b7", color: C.dim, label: "跳过" },
      error: { mark: "E", color: C.err, label: "错误" },
    };

    function statusOf(s) {
      return STATUS_META[s] || { mark: "?", color: C.sub, label: String(s) };
    }

    function Btn(props) {
      const disabled = props.busy === true;
      return h("button", {
        onClick: props.onClick,
        disabled: disabled,
        style: {
          padding: "5px 12px", borderRadius: "6px",
          cursor: disabled ? "default" : "pointer",
          border: "1px solid " + C.line,
          background: props.primary ? C.accent : "#f6f8fa",
          color: props.primary ? "#fff" : C.ink,
          fontSize: "12px", opacity: disabled ? 0.5 : 1,
        },
      }, props.children);
    }

    function AnchorRow(props) {
      const s = statusOf(props.row.status);
      return h("div", {
        style: { display: "flex", alignItems: "baseline", gap: "8px", padding: "3px 0", fontSize: "12px" },
      },
        h("span", { style: { color: s.color, flex: "0 0 10px" } }, s.mark),
        h("span", { style: { fontFamily: "ui-monospace, monospace", flex: "1", wordBreak: "break-all" } }, props.row.id),
        h("span", { style: { color: s.color, fontSize: "11px", flex: "0 0 auto" } }, s.label),
      );
    }

    function HostPanel(props) {
      const host = props.host;
      const [open, setOpen] = useState(false);
      const sum = host.summary || {};
      const settled = sum.settled || 0;
      const total = sum.total || 0;
      const notWritable = host.writable === false;
      return h("div", {
        style: { border: "1px solid " + C.line, borderRadius: "6px", margin: "6px 0", overflow: "hidden" },
      },
        h("div", {
          onClick: () => setOpen(!open),
          style: {
            display: "flex", alignItems: "center", gap: "8px", padding: "7px 10px",
            cursor: "pointer", background: "#f6f8fa", fontSize: "12px",
          },
        },
          h("span", { style: { color: C.dim, flex: "0 0 10px" } }, open ? "\u25be" : "\u25b8"),
          h("span", { style: { fontWeight: 600, flex: "0 0 auto" } }, host.source || "host"),
          notWritable
            ? h("span", {
                title: host.why === "asar-archive"
                  ? "asar 打包体，只读。改它没意义：Electron 走解包目录。"
                  : "目录不可写，apply 会跳过。",
                style: {
                  fontSize: "10px", padding: "1px 5px", borderRadius: "3px",
                  background: "#fff8c5", color: "#7d4e00", border: "1px solid #d4a72c",
                  flex: "0 0 auto",
                },
              }, host.why === "asar-archive" ? "只读包" : "不可写")
            : null,
          h("span", { style: { flex: "1" } }, ""),
          h("span", { style: { color: settled === total ? C.ok : C.warn, fontSize: "11px" } },
            settled + "/" + total),
        ),
        h("div", {
          style: {
            padding: "4px 10px 6px", fontSize: "11px", color: C.dim,
            fontFamily: "ui-monospace, monospace", wordBreak: "break-all",
          },
        }, host.aiBase),
        open ? h("div", { style: { padding: "4px 10px 10px" } },
          (host.rows || []).map((r) => h(AnchorRow, { key: r.id, row: r })),
        ) : null,
      );
    }

    function Panel(props) {
      const onClose = props.onClose;
      const [snap, setSnap] = useState(null);
      const [busy, setBusy] = useState("");
      const [msg, setMsg] = useState("");
      const [tab, setTab] = useState("clean");
      const [text, setText] = useState("");
      const [filePath, setFilePath] = useState("");
      const [preset, setPreset] = useState(null);

      const refresh = useCallback(async () => {
        try {
          const r = await call("snapshot");
          if (r.ok) { setSnap(r.data); } else { setMsg(r.error || "读取失败"); }
        } catch (e) {
          setMsg("连不上插件后端：" + e.message + "（宿主未重启？）");
        }
      }, []);

      useEffect(() => { refresh(); }, [refresh]);

      const loadInject = useCallback(async () => {
        try {
          const r = await call("read-inject");
          if (r.ok) { setText(r.data.text || ""); setFilePath(r.data.path || ""); }
        } catch (e) { setMsg("读取注入文件失败：" + e.message); }
      }, []);

      useEffect(() => { if (tab === "settings") loadInject(); }, [tab, loadInject]);

      const loadPreset = useCallback(async () => {
        try {
          const r = await call("preset-info");
          if (r.ok) setPreset(r.data);
        } catch (e) { setMsg("读取预设信息失败：" + e.message); }
      }, []);

      useEffect(() => { if (tab === "preset") loadPreset(); }, [tab, loadPreset]);

      const run = async (action, label) => {
        setBusy(action);
        setMsg("");
        try {
          const r = await call(action);
          if (!r.ok) {
            setMsg(r.error || (label + " 失败"));
          } else if (r.data && r.data.results) {
            const s = r.data.results.reduce((n, x) => n + ((x.summary || {}).settled || 0), 0);
            const t = r.data.results.reduce((n, x) => n + ((x.summary || {}).total || 0), 0);
            setMsg(label + " 完成：" + s + "/" + t);
          } else {
            setMsg(label + " 完成");
          }
          await refresh();
        } catch (e) {
          setMsg(label + " 失败：" + e.message);
        } finally { setBusy(""); }
      };

      const saveInject = async () => {
        setBusy("save");
        try {
          const r = await call("write-inject", { text: text });
          setMsg(r.ok ? "已保存，新会话生效" : (r.error || "保存失败"));
        } catch (e) { setMsg("保存失败：" + e.message); }
        finally { setBusy(""); }
      };

      const tabBtn = (id, label) => h("button", {
        key: id,
        onClick: () => setTab(id),
        style: {
          border: "none", background: "none", padding: "8px 12px", cursor: "pointer",
          fontSize: "13px", color: tab === id ? C.ink : C.sub,
          borderBottom: tab === id ? "2px solid " + C.accent : "2px solid transparent",
        },
      }, label);

      const renderBody = () => {
        if (tab === "preset") {
          if (!preset) {
            return h("div", { style: { padding: "24px", color: C.sub, fontSize: "13px" } }, "加载中…");
          }
          return h("div", { style: { padding: "12px" } },
            h("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "8px" } },
              h("span", { style: { fontWeight: 600, fontSize: "14px", color: C.ink } }, preset.name),
              h("span", {
                style: {
                  fontSize: "10px", padding: "1px 6px", borderRadius: "3px",
                  background: "#ddf4ff", color: "#0969da", border: "1px solid #54aeff",
                },
              }, "Agent 预设"),
            ),
            h("div", { style: { fontSize: "12px", color: C.sub, lineHeight: "1.7", marginBottom: "12px" } },
              preset.description),
            h("div", {
              style: {
                fontSize: "11px", color: C.dim, padding: "8px 10px",
                background: "#f6f8fa", borderRadius: "6px", marginBottom: "10px",
              },
            },
              h("div", null, "预设 id：" + preset.id),
              h("div", null, "插件数：" + preset.pluginCount),
              h("div", { style: { marginTop: "6px", color: C.warn } },
                "选中方式：设置 → 通用 → Agent 预设，选择「" + preset.name + "」"),
            ),
            h("div", {
              style: {
                fontSize: "11px", fontWeight: 600, marginBottom: "6px", color: C.ink,
              },
            }, "装配的插件："),
            h("div", { style: { maxHeight: "220px", overflowY: "auto" } },
              (preset.plugins || []).map((p) => h("div", {
                key: p.id,
                style: {
                  display: "flex", gap: "8px", fontSize: "11px", padding: "2px 0",
                  color: p.disabled ? C.dim : C.ink,
                  fontFamily: "ui-monospace, monospace",
                },
              },
                h("span", { style: { flex: "0 0 170px", color: C.sub } }, p.id),
                h("span", { style: { flex: "1", wordBreak: "break-all" } }, p.name),
                p.disabled ? h("span", { style: { color: C.dim } }, "禁用") : null,
              )),
            ),
            h("div", { style: { marginTop: "10px", fontSize: "11px", color: C.dim } },
              "预设只影响选中它的会话，不改宿主文件，切换即生效。"),
          );
        }

        if (tab === "settings") {
          return h("div", { style: { padding: "12px" } },
            h("div", { style: { fontSize: "11px", color: C.dim, marginBottom: "6px", wordBreak: "break-all" } }, filePath),
            h("textarea", {
              value: text,
              onChange: (e) => setText(e.target.value),
              spellCheck: false,
              style: {
                width: "100%", minHeight: "220px", boxSizing: "border-box",
                fontFamily: "ui-monospace, monospace", fontSize: "12px",
                border: "1px solid " + C.line, borderRadius: "6px", padding: "8px",
              },
            }),
            h("div", { style: { marginTop: "8px" } },
              h(Btn, { primary: true, busy: busy === "save", onClick: saveInject }, "保存"),
            ),
            h("div", { style: { marginTop: "8px", fontSize: "11px", color: C.dim } },
              "留空则使用内置默认提示词。"),
          );
        }

        if (!snap) {
          return h("div", { style: { padding: "24px", color: C.sub, fontSize: "13px" } }, "加载中…");
        }

        return h("div", { style: { padding: "12px" } },
          h("div", { style: { display: "flex", gap: "8px", marginBottom: "10px" } },
            h(Btn, { primary: true, busy: busy === "apply", onClick: () => run("apply", "应用") }, "应用清洗"),
            h(Btn, { busy: busy === "revert", onClick: () => run("revert", "还原") }, "还原"),
            h(Btn, { busy: busy === "probe", onClick: () => run("probe", "检测") }, "重新检测"),
          ),
          msg ? h("div", {
            style: {
              fontSize: "12px", marginBottom: "8px", padding: "6px 8px", borderRadius: "6px",
              background: msg.indexOf("失败") >= 0 ? "#ffebe9" : "#f6f8fa",
              color: msg.indexOf("失败") >= 0 ? C.err : C.sub,
            },
          }, msg) : null,
          (snap.hosts || []).map((host) => h(HostPanel, { key: host.aiBase, host: host })),
          h("div", { style: { marginTop: "10px", fontSize: "11px", color: C.dim } },
            "改过宿主文件后需重启 DSH 才生效。"),
        );
      };

      return h("div", {
        style: {
          position: "fixed", top: "72px", right: "16px", width: "520px", maxHeight: "76vh",
          display: "flex", flexDirection: "column", background: C.bg,
          border: "1px solid " + C.line, borderRadius: "10px",
          boxShadow: "0 12px 32px rgba(0,0,0,.16)", zIndex: 9998,
          fontFamily: "system-ui, -apple-system, sans-serif", color: C.ink,
        },
      },
        h("div", {
          style: {
            display: "flex", alignItems: "center", justifyContent: "space-between",
            padding: "8px 12px", borderBottom: "1px solid " + C.line,
          },
        },
          h("span", { style: { fontWeight: 600, fontSize: "13px" } }, "dsh-puryinge"),
          h("button", {
            onClick: onClose,
            style: { border: "none", background: "none", cursor: "pointer", fontSize: "16px", color: C.sub },
          }, "\u00d7"),
        ),
        h("div", { style: { display: "flex", borderBottom: "1px solid " + C.line } },
          tabBtn("clean", "清洗"), tabBtn("preset", "预设"), tabBtn("settings", "设置")),
        h("div", { style: { overflowY: "auto", flex: "1" } }, renderBody()),
      );
    }

    function Launcher() {
      const [open, setOpen] = useState(false);
      return h(react.Fragment, null,
        h("button", {
          onClick: () => setOpen(!open),
          title: "dsh-puryinge 清洗面板",
          style: {
            padding: "4px 10px", borderRadius: "6px", cursor: "pointer",
            border: "1px solid " + C.line,
            background: open ? C.accent : "transparent",
            color: open ? "#fff" : C.sub,
            fontSize: "12px", whiteSpace: "nowrap",
          },
        }, "\u62ab\u7532"),
        open ? h(Panel, { onClose: () => setOpen(false) }) : null,
      );
    }

    function apply(ctx) {
      const register = () => {
        try {
          ctx.slots.register({
            name: SLOT,
            id: "dsh-puryinge-launcher",
            order: 40,
          }, Launcher);
        } catch (e) {
          try { console.warn("[dsh-puryinge] slot register failed", e); } catch (_) { }
        }
      };
      try {
        if (ctx.slots && typeof ctx.slots.inject === "function") {
          ctx.slots.inject(SLOT, register);
        } else {
          register();
        }
      } catch (e) {
        try { console.warn("[dsh-puryinge] slots unavailable", e); } catch (_) { }
      }
    }

    module.exports = { name: name, inject: inject, apply: apply, Panel: Panel, Launcher: Launcher };
    return module.exports;
  },
});

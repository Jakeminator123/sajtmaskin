/**
 * Runtime of the registry item preview shell (runs INSIDE the sandboxed iframe).
 *
 * Plain modern JavaScript, served raw: a function expression called as
 * `(runtime)(CONFIG, core)` where `core` is `createPreviewCore()` from
 * `core.ts`. Keep it free of backticks and `${`, it lives in a String.raw
 * template. Bundlers never see the `import()` calls below, which is why they
 * live here and not in `core.ts`.
 *
 * Flow: announce `ready` → receive `load` (source + look) → transform TS/JSX
 * with sucrase in a module worker (main thread as fallback) → plan the module
 * graph (`core.planPreview`) → one Blob URL per module and ONE import map,
 * injected before any module loads in this document → import React, the
 * entry and motion namespaces → render inside an error boundary → report
 * `ready` and the content height. `update` applies tokens/dark live and
 * re-mounts for effects.
 */
export const PREVIEW_SHELL_RUNTIME = String.raw`function (CONFIG, core) {
  "use strict";
  var MSG = CONFIG.messages;
  var root = document.getElementById("sm-root");
  var state = {
    phase: "idle",
    message: undefined,
    gotLoad: false,
    loadStarted: false,
    height: 0,
    tokenKeys: [],
    dark: false,
    effects: { motion: true, parallax: true },
    plan: null,
    note: null,
    entryKind: "component",
    entrySource: "",
    relatedSources: [],
    React: null,
    reactRoot: null,
    component: null,
    props: null,
    motion: [],
    mountKey: 0
  };
  var flags = (window.__smPreviewFlags = { parallax: true });
  var Boundary = null;
  var Probe = null;

  function text(error) {
    if (!error) return "okänt fel";
    if (typeof error === "string") return error;
    return String(error.message || error);
  }

  function post(message) {
    try {
      window.parent.postMessage(message, "*");
    } catch (error) {
      /* parent gone */
    }
  }

  function report(phase, message) {
    state.phase = phase;
    state.message = message || undefined;
    post({ type: MSG.status, state: phase, message: state.message, height: state.height || undefined });
  }

  function showNote(message) {
    var box = document.createElement("div");
    box.className = "sm-note";
    box.textContent = message;
    root.replaceChildren(box);
    queueMeasure();
  }

  function fail(message) {
    report("error", message);
    if (!state.reactRoot) showNote(message);
  }

  // ---- Sandbox hardening: opaque origin has no storage or cookies, and links must not navigate away.
  function memoryStorage() {
    var data = new Map();
    return {
      getItem: function (key) { key = String(key); return data.has(key) ? data.get(key) : null; },
      setItem: function (key, value) { data.set(String(key), String(value)); },
      removeItem: function (key) { data.delete(String(key)); },
      clear: function () { data.clear(); },
      key: function (index) { return Array.from(data.keys())[index] || null; },
      get length() { return data.size; }
    };
  }
  ["localStorage", "sessionStorage"].forEach(function (name) {
    try {
      window[name].getItem("sm");
    } catch (error) {
      try { Object.defineProperty(window, name, { configurable: true, value: memoryStorage() }); } catch (ignored) {}
    }
  });
  try {
    void document.cookie;
  } catch (error) {
    var jar = {};
    try {
      Object.defineProperty(document, "cookie", {
        configurable: true,
        get: function () {
          return Object.keys(jar).map(function (key) { return key + "=" + jar[key]; }).join("; ");
        },
        set: function (value) {
          var pair = String(value).split(";")[0];
          var at = pair.indexOf("=");
          if (at > 0) jar[pair.slice(0, at).trim()] = pair.slice(at + 1).trim();
        }
      });
    } catch (ignored) {}
  }
  document.addEventListener("click", function (event) {
    var target = event.target;
    var link = target && target.closest ? target.closest("a[href]") : null;
    if (!link) return;
    var href = link.getAttribute("href") || "";
    if (href.charAt(0) !== "#") event.preventDefault();
  }, true);
  document.addEventListener("submit", function (event) { event.preventDefault(); }, true);

  // ---- Look: tokens, dark mode, effects.
  function applyTokens(tokens) {
    var style = document.documentElement.style;
    var next = [];
    if (tokens && typeof tokens === "object") {
      Object.keys(tokens).forEach(function (name) {
        var value = tokens[name];
        if (!/^--[A-Za-z0-9_-]{1,64}$/.test(name) || typeof value !== "string" || value.length > 400) return;
        style.setProperty(name, value);
        next.push(name);
      });
    }
    state.tokenKeys.forEach(function (name) {
      if (next.indexOf(name) < 0) style.removeProperty(name);
    });
    state.tokenKeys = next;
  }

  function applyDark(dark) {
    state.dark = dark === true;
    document.documentElement.classList.toggle("dark", state.dark);
    document.documentElement.style.colorScheme = state.dark ? "dark" : "light";
  }

  function syncMotionGlobals() {
    state.motion.forEach(function (mod) {
      try {
        if (mod && mod.MotionGlobalConfig) mod.MotionGlobalConfig.skipAnimations = !state.effects.motion;
      } catch (ignored) {}
    });
  }

  function applyEffects(effects) {
    var motion = !(effects && effects.motion === false);
    var parallax = !(effects && effects.parallax === false);
    var changed = motion !== state.effects.motion || parallax !== state.effects.parallax;
    state.effects = { motion: motion, parallax: parallax };
    flags.parallax = parallax;
    var off = document.getElementById("sm-motion-off");
    if (off) off.media = motion ? "not all" : "all";
    syncMotionGlobals();
    return changed;
  }

  function applyLook(data, allowRemount) {
    if ("tokens" in data) applyTokens(data.tokens);
    if ("dark" in data) applyDark(data.dark);
    if ("effects" in data) {
      var changed = applyEffects(data.effects);
      if (changed && allowRemount && state.reactRoot) {
        state.mountKey += 1;
        render();
      }
    }
  }

  // ---- Height reporting.
  // The root may be a viewport-tall flex box (centring), so measure its children plus padding.
  function contentHeight() {
    var top = Infinity;
    var bottom = -Infinity;
    for (var i = 0; i < root.children.length; i += 1) {
      var rect = root.children[i].getBoundingClientRect();
      if (!rect.width && !rect.height) continue;
      top = Math.min(top, rect.top);
      bottom = Math.max(bottom, rect.bottom);
    }
    if (bottom < top) return Math.ceil(root.getBoundingClientRect().height);
    var style = getComputedStyle(root);
    return Math.ceil(bottom - top + (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0));
  }

  var measureQueued = false;
  function measure() {
    measureQueued = false;
    var height = contentHeight();
    if (!height || Math.abs(height - state.height) < 1) return;
    state.height = height;
    if (state.phase !== "idle") post({ type: MSG.status, state: state.phase, message: state.message, height: height });
  }
  function queueMeasure() {
    if (measureQueued) return;
    measureQueued = true;
    // rAF stalls in offscreen frames; a timer keeps the height honest there too.
    setTimeout(measure, 60);
  }
  if (typeof ResizeObserver === "function") {
    var sizes = new ResizeObserver(queueMeasure);
    sizes.observe(root);
    new MutationObserver(function () {
      sizes.disconnect();
      sizes.observe(root);
      for (var i = 0; i < root.children.length; i += 1) sizes.observe(root.children[i]);
      queueMeasure();
    }).observe(root, { childList: true });
  }

  // ---- TS/JSX transform: sucrase in a module worker, main thread as fallback.
  var TRANSFORM_OPTIONS = "{ transforms: file.transforms, jsxRuntime: 'automatic', production: true, disableESTransforms: true, filePath: file.path }";
  var WORKER_SOURCE = [
    "var sucrase = null;",
    "self.onmessage = function (event) {",
    "  var data = event.data;",
    "  (sucrase ? Promise.resolve(sucrase) : import(data.url)).then(function (mod) {",
    "    sucrase = mod;",
    "    self.postMessage({ out: data.files.map(function (file) {",
    "      try { return { path: file.path, code: mod.transform(file.code, " + TRANSFORM_OPTIONS + ").code }; }",
    "      catch (error) { return { path: file.path, error: String((error && error.message) || error) }; }",
    "    }) });",
    "  }, function (error) { self.postMessage({ fatal: String((error && error.message) || error) }); });",
    "};"
  ].join("\n");

  function transformOnMainThread(jobs) {
    return import(CONFIG.sucraseUrl).then(function (mod) {
      return jobs.map(function (file) {
        try {
          return {
            path: file.path,
            code: mod.transform(file.code, {
              transforms: file.transforms,
              jsxRuntime: "automatic",
              production: true,
              disableESTransforms: true,
              filePath: file.path
            }).code
          };
        } catch (error) {
          return { path: file.path, error: text(error) };
        }
      });
    });
  }

  function transformFiles(files) {
    var jobs = files.map(function (file) {
      return { path: file.path, code: file.content, transforms: core.transformsFor(file.path) };
    });
    return new Promise(function (resolve, reject) {
      var done = false;
      var worker = null;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        if (worker) worker.terminate();
        reject(new Error("tidsgränsen gick ut"));
      }, CONFIG.transformTimeoutMs);
      function settle(promise) {
        if (worker) {
          worker.onmessage = null;
          worker.onerror = null;
          worker.terminate();
          worker = null;
        }
        promise.then(function (value) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(value);
        }, function (error) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          reject(error);
        });
      }
      try {
        worker = new Worker(URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" })), { type: "module" });
      } catch (error) {
        settle(transformOnMainThread(jobs));
        return;
      }
      worker.onmessage = function (event) {
        var data = event.data || {};
        settle(data.fatal ? transformOnMainThread(jobs) : Promise.resolve(data.out));
      };
      worker.onerror = function (event) {
        if (event && event.preventDefault) event.preventDefault();
        settle(transformOnMainThread(jobs));
      };
      worker.postMessage({ url: CONFIG.sucraseUrl, files: jobs });
    });
  }

  // ---- Module graph, import map, boot.
  function collectFiles(source) {
    var list = [];
    var seen = {};
    function add(path, content, own, type) {
      var normal = core.normalizePath(path || "");
      if (!normal || seen[normal] || typeof content !== "string") return;
      seen[normal] = true;
      list.push({ path: normal, content: content, own: own, type: type || null });
    }
    (Array.isArray(source.files) ? source.files : []).forEach(function (file) {
      if (file) add(file.path, file.content, true, file.type);
    });
    (Array.isArray(source.dependencyFiles) ? source.dependencyFiles : []).forEach(function (file) {
      if (file) add(file.path, file.content, false, null);
    });
    return list;
  }

  function install(plan) {
    var imports = {};
    Object.keys(plan.remote).forEach(function (spec) { imports[spec] = plan.remote[spec]; });
    plan.modules.forEach(function (mod) {
      var label = String(mod.path || mod.key).replace(/\s/g, "_");
      imports[mod.key] = URL.createObjectURL(new Blob([mod.code + "\n//# sourceURL=" + label + "\n"], { type: "text/javascript" }));
    });
    var map = document.createElement("script");
    map.type = "importmap";
    map.textContent = JSON.stringify({ imports: imports });
    document.head.appendChild(map);
    if (plan.css) {
      var style = document.createElement("style");
      style.setAttribute("type", "text/tailwindcss");
      style.textContent = plan.css;
      document.head.appendChild(style);
    }
  }

  function pickDefault(mod, member) {
    if (mod && typeof mod[member] === "function") return mod;
    if (mod && mod.default && typeof mod.default[member] === "function") return mod.default;
    return mod;
  }

  function isComponent(value) {
    return typeof value === "function" || Boolean(value && typeof value === "object" && value.$$typeof);
  }

  // Export name of the component to render, or null.
  function pickComponentName(mod, names) {
    if (names.indexOf("default") >= 0 && isComponent(mod.default)) return "default";
    for (var i = 0; i < names.length; i += 1) {
      if (names[i] !== "default" && core.isPascalCase(names[i]) && isComponent(mod[names[i]])) return names[i];
    }
    if (isComponent(mod.default)) return "default";
    var rest = Object.keys(mod).filter(core.isPascalCase);
    for (var j = 0; j < rest.length; j += 1) if (isComponent(mod[rest[j]])) return rest[j];
    return null;
  }

  // Props for the mount: samples from the entry's props type when it declares
  // required ones, otherwise exactly as before (children for a bare component).
  function mountProps(exportName) {
    var props = null;
    try {
      props = core.sampleProps(state.entrySource, exportName, state.relatedSources);
    } catch (error) {
      props = null;
    }
    if (state.entryKind === "component") {
      if (!props) return { children: "Exempel" };
      if (!Object.prototype.hasOwnProperty.call(props, "children")) props.children = "Exempel";
    }
    return props;
  }

  function makeComponents(R) {
    Boundary = class SmPreviewBoundary extends R.Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }
      static getDerivedStateFromError(error) {
        return { error: error };
      }
      componentDidCatch(error) {
        report("error", "Komponenten kastade ett fel: " + text(error));
      }
      render() {
        if (this.state.error) {
          return R.createElement("div", { className: "sm-note" }, "Komponenten kastade ett fel: " + text(this.state.error));
        }
        return this.props.children;
      }
    };
    Probe = function SmReadyProbe() {
      R.useEffect(function () {
        report("ready", state.note || undefined);
        queueMeasure();
      }, []);
      return null;
    };
  }

  function render() {
    var R = state.React;
    var element = R.createElement(state.component, state.props);
    if (!state.effects.motion) {
      state.motion.forEach(function (mod) {
        if (mod && mod.MotionConfig) element = R.createElement(mod.MotionConfig, { reducedMotion: "always" }, element);
      });
    }
    state.reactRoot.render(R.createElement(Boundary, { key: state.mountKey }, element, R.createElement(Probe, null)));
  }

  function diagnose(plan, error) {
    var first = text(error);
    var specs = Object.keys(plan.remote).filter(function (spec) { return spec.slice(-1) !== "/"; });
    return Promise.all(specs.map(function (spec) {
      return fetch(plan.remote[spec]).then(function (response) {
        return response.ok ? null : spec + " (HTTP " + response.status + ")";
      }, function () {
        return spec + " (nätverksfel)";
      });
    })).then(function (results) {
      var bad = results.filter(Boolean);
      if (bad.length) {
        fail("Paket kunde inte hämtas från esm.sh: " + bad.join(", ") + ".");
        return;
      }
      var locals = plan.modules.filter(function (mod) { return mod.path; }).reverse();
      return locals.reduce(function (chain, mod) {
        return chain.then(function (found) {
          if (found) return found;
          return import(mod.key).then(function () { return null; }, function (failure) {
            return mod.path + ": " + text(failure);
          });
        });
      }, Promise.resolve(null)).then(function (found) {
        fail("Byggstenen kunde inte laddas. " + (found || first));
      });
    });
  }

  function boot(plan) {
    var specs = ["react", "react-dom/client", plan.entryKey].concat(plan.motionSpecifiers);
    return Promise.all(specs.map(function (spec) { return import(spec); })).then(function (mods) {
      var R = pickDefault(mods[0], "createElement");
      var client = pickDefault(mods[1], "createRoot");
      var componentName = pickComponentName(mods[2], plan.entryExports);
      if (!componentName) {
        fail("Hittade ingen React-komponent bland exporterna (" + (plan.entryExports.join(", ") || "inga") + ").");
        return;
      }
      state.React = R;
      state.component = mods[2][componentName];
      state.props = mountProps(componentName);
      state.motion = mods.slice(3);
      syncMotionGlobals();
      makeComponents(R);
      root.replaceChildren();
      state.reactRoot = client.createRoot(root);
      render();
    }, function (error) {
      return diagnose(plan, error);
    });
  }

  function load(data) {
    if (state.loadStarted) return;
    state.loadStarted = true;
    report("loading");
    applyLook(data, false);
    var source = data.source && typeof data.source === "object" ? data.source : {};
    var files = collectFiles(source);
    var entry = core.pickEntry(files.filter(function (file) { return file.own; }));
    if (!entry) {
      fail("Hittade ingen komponent att visa bland byggstenens filer.");
      return;
    }
    state.entryKind = entry.kind;
    root.setAttribute("data-kind", entry.kind);
    var scripts = files.filter(function (file) { return core.fileKind(file.path) === "script"; });
    // Raw TS of the entry (types intact) and its sibling files, for sample props.
    scripts.forEach(function (file) {
      if (file.path === entry.path) state.entrySource = file.content;
      else if (file.own) state.relatedSources.push(file.content);
    });
    transformFiles(scripts).then(function (results) {
      var byPath = {};
      (results || []).forEach(function (result) { byPath[result.path] = result; });
      var planFiles = files.map(function (file) {
        if (core.fileKind(file.path) !== "script") return { path: file.path, own: file.own, code: file.content };
        var result = byPath[file.path] || { error: "saknar resultat" };
        return {
          path: file.path,
          own: file.own,
          code: typeof result.code === "string" ? result.code : null,
          error: result.error || null
        };
      });
      var plan = core.planPreview({
        files: planFiles,
        entryPath: entry.path,
        npm: Array.isArray(source.npm) ? source.npm : [],
        pins: CONFIG.pins
      });
      if (plan.fatal) {
        fail(plan.fatal);
        return;
      }
      state.plan = plan;
      state.note = core.describePlanGaps(plan);
      install(plan);
      return boot(plan);
    }, function (error) {
      fail("Kunde inte ladda TypeScript-omvandlaren (sucrase från esm.sh): " + text(error));
    }).catch(function (error) {
      fail("Förhandsvisningen stannade: " + text(error));
    });
  }

  // ---- Handshake with the admin page.
  window.addEventListener("message", function (event) {
    if (event.source !== window.parent || window.parent === window) return;
    var data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type === MSG.load) {
      state.gotLoad = true;
      load(data);
    } else if (data.type === MSG.update) {
      applyLook(data, true);
    }
  });

  var announced = 0;
  function announce() {
    if (state.gotLoad || announced >= CONFIG.maxAnnouncements || window.parent === window) return;
    announced += 1;
    post({ type: MSG.ready });
    setTimeout(announce, 500);
  }
  announce();
}`;

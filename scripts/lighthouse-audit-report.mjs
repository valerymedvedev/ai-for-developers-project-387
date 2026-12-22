import { readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { checkedFile, checkSensitiveContent } from "./opencode-pr.mjs";

export const routes = ["/", "/booking"];
const categories = ["performance", "accessibility", "best-practices", "seo"];
const reportOnly = ["meta-description", "llms-txt", "ard-schema"];
const accessibility = [
  "button-name", "color-contrast", "document-title", "html-has-lang", "label", "link-name", "target-size",
];
const reportLimit = 8 * 1024 * 1024;
const reportName = /^[a-z0-9_-]+\.report\.(?:html|json)$/iu;
const loopback = /^http:\/\/127\.0\.0\.1:\d{1,5}$/u;
const metrics = ["largest-contentful-paint", "cumulative-layout-shift", "total-blocking-time"];
const binaryAudits = [...accessibility, "errors-in-console", "robots-txt", ...reportOnly];
const completedModes = new Set(["binary", "numeric", "notApplicable", "manual", "informative", "metricSavings"]);

function verifyAudits({ audits, categories: results }, route) {
  const auditResult = (id) => Object.hasOwn(audits, id) ? audits[id] : undefined;
  const notApplicable = (audit) => audit?.scoreDisplayMode === "notApplicable" && audit.score === null;
  for (const id of binaryAudits) {
    const audit = auditResult(id);
    if (!notApplicable(audit) && (audit?.scoreDisplayMode !== "binary" || ![0, 1].includes(audit.score))) {
      throw new Error(`Lighthouse: отсутствует корректный результат ${id} для ${route}`);
    }
  }
  for (const id of metrics) {
    const audit = auditResult(id);
    if (!notApplicable(audit) && (audit?.scoreDisplayMode !== "numeric" || !Number.isFinite(audit.numericValue))) {
      throw new Error(`Lighthouse: отсутствует корректный результат ${id} для ${route}`);
    }
  }
  for (const name of categories) {
    const refs = results[name].auditRefs;
    if (!Array.isArray(refs) || !refs.length || refs.some((ref) =>
      typeof ref?.id !== "string" || !completedModes.has(auditResult(ref.id)?.scoreDisplayMode))) {
      throw new Error(`Lighthouse: неполные или ошибочные проверки категории ${name} для ${route}`);
    }
  }
}

function consoleKinds(audit, origin) {
  return (audit.details?.items ?? []).flatMap(({ source, description, sourceLocation }) => {
    const kind = /^(?:Uncaught(?: \(in promise\))? )?(TypeError|ReferenceError|RangeError|SyntaxError|Error):/u
      .exec(description)?.[1];
    const url = sourceLocation?.url;
    if (source !== "javascript" || !kind || typeof url !== "string" || !url.startsWith(`${origin}/assets/`)) {
      return [];
    }
    const path = url.slice(origin.length);
    if (!/^\/assets\/[^/?#]+\.js$/u.test(path)) return [];
    const message = description.replaceAll(origin, "<origin>")
      .replace(/\/assets\/[^/\s?:#]+\.js(?::\d+(?::\d+)?)?/gu, "<bundle>");
    const signature = createHash("sha256").update(message).digest("hex").slice(0, 16);
    return [`${kind}:${signature}`];
  });
}

function candidate(mode, scope, audit, affected, facts, evidence, signature) {
  const id = `${mode}:calendar:mobile:${scope}:${audit}`;
  return { id: signature ? `${id}:${signature}` : id, audit, routes: affected, facts, evidence };
}

export function normalizeReports(reports, { sha, mode, origin, ...tools }) {
  if (!/^[a-f0-9]{40}$/u.test(sha) || !["live", "demo"].includes(mode) || !loopback.test(origin)) {
    throw new Error("Некорректные параметры аудита");
  }
  const pages = new Map(routes.map((route) => [route, []]));
  for (const report of reports) {
    const route = routes.find((path) => report?.finalDisplayedUrl === `${origin}${path}`);
    if (!route || report.requestedUrl !== `${origin}${route}` || report.runtimeError ||
        report.configSettings?.formFactor !== "mobile" || report.lighthouseVersion !== "13.9.0" ||
        !report.audits || typeof report.audits !== "object" || Array.isArray(report.audits) ||
        !categories.every((name) => Number.isFinite(report.categories?.[name]?.score))) {
      throw new Error("Некорректный или незавершённый прогон Lighthouse");
    }
    verifyAudits(report, route);
    pages.get(route).push(report);
  }
  if ([...pages.values()].some((runs) => runs.length !== 3)) {
    throw new Error("Нужно ровно три отчёта Lighthouse для каждой страницы");
  }

  const live = [];
  const robots = [];
  const observations = [];
  for (const [route, runs] of pages) {
    const failed = (id) => runs.map(({ audits }) => audits[id]).filter(
      (audit) => audit?.score === 0 && audit.scoreDisplayMode === "binary",
    );
    const invalidRobots = failed("robots-txt").filter(({ details }) => details?.items?.length > 0);
    if (invalidRobots.length === 3) {
      robots.push({
        route,
        html: invalidRobots.every(({ details }) =>
          details.items.some(({ line }) => /^\s*<!doctype html\b/iu.test(line))),
        errors: Math.min(...invalidRobots.map(({ details }) => details.items.length)),
      });
    }
    for (const audit of accessibility) {
      if (failed(audit).length === 3) {
        live.push(candidate("live", route, audit, [route], ["binary-failure"],
          `Проверка ${audit} не пройдена в 3 из 3 мобильных прогонов.`));
      }
    }
    const errors = failed("errors-in-console").map((audit) => consoleKinds(audit, origin));
    if (errors.length === 3) {
      const common = [...new Set(errors[0])].filter((signature) =>
        errors.every((signatures) => signatures.includes(signature))).sort();
      for (const signature of common) {
        const [kind] = signature.split(":");
        live.push(candidate("live", route, "errors-in-console", [route], [signature],
          `Ошибка ${kind} из JavaScript Calendar повторилась в 3 из 3 прогонов. Сигнатура: ${signature}.`, signature));
      }
    }
    observations.push({
      route,
      scores: Object.fromEntries(categories.map((name) => [name, runs.map((r) => r.categories[name].score)])),
      metrics: Object.fromEntries(metrics.map((name) => [name, runs.map(({ audits }) => {
        const value = audits[name]?.numericValue;
        return Number.isFinite(value) ? value : null;
      })])),
      failures: Object.fromEntries(binaryAudits
        .map((id) => [id, failed(id).length]).filter(([, count]) => count > 0)),
    });
  }
  if (robots.length) {
    const html = robots.every((row) => row.html);
    live.unshift(candidate("live", "site", "robots-txt", robots.map((row) => row.route),
      [html ? "spa-html" : "syntax"], `${html ? "В /robots.txt получен HTML приложения." : "В /robots.txt обнаружен некорректный синтаксис."} ` +
      robots.map(({ route, errors }) => `${route}: 3/3, не менее ${errors} ошибок разбора`).join("; ") + "."));
  }
  const demo = candidate("demo", "site", "sample", ["/"], ["teaching-fixture"],
    "Учебные данные: подготовленная проверка заголовка не проходит 3/3. Это не измеренный дефект Calendar.");
  return {
    sha, mode, origin, tools: { ...tools, lighthouse: "13.9.0", opencode: "2.5.1" },
    parameters: { application: "Calendar", formFactor: "mobile", categories, reportOnly, routes, runsPerRoute: 3 },
    observations,
    candidates: mode === "live" ? live : live.length ? [] : [demo],
    demoBlockedByLive: mode === "demo" ? live : [],
  };
}

export function loadReports(directory) {
  const read = (name) => {
    const contents = checkedFile(join(directory, name), reportLimit);
    checkSensitiveContent(contents);
    return contents;
  };
  const manifest = JSON.parse(read("manifest.json"));
  if (!Array.isArray(manifest) || manifest.length !== 6) throw new Error("Некорректный manifest Lighthouse");
  const expected = new Set(["manifest.json"]);
  const reports = manifest.map(({ jsonPath, htmlPath }) => {
    const json = basename(jsonPath);
    const html = basename(htmlPath);
    if (!reportName.test(json) || !json.endsWith(".json") || html !== json.replace(/\.json$/u, ".html") ||
        expected.has(json)) throw new Error("Некорректные или повторные имена отчётов Lighthouse");
    expected.add(json);
    expected.add(html);
    if (!read(html).length) throw new Error("Пустой HTML-отчёт Lighthouse");
    return JSON.parse(read(json));
  });
  if (readdirSync(directory).some((name) => name !== "summary.json" && !expected.has(name))) {
    throw new Error("Неожиданное содержимое каталога отчётов Lighthouse");
  }
  return reports;
}

/** Short answers for the moment something does not work, and where to read on. */
import { SOURCE_URL } from "./hints.ts";
import { t } from "./i18n.ts";
import { Icon, Panel, Reload, Say } from "./ui.tsx";

const WIFI = { de: "https://support.tonies.com/hc/de/articles/29036588511762-Wie-richte-ich-eine-WLAN-Verbindung-ohne-den-Setup-Assistenten-ein", en: "https://support.tonies.com/hc/en-150/articles/29036588511762-How-do-I-set-up-a-Wi-Fi-connection-without-the-setup-assistant" };
const Out = ({ href, children }: { href: string; children: string }) => <a class="out" href={href} target="_blank" rel="noreferrer"><span class="grow">{children}</span><Icon name="next" size={20} /></a>;
const Steps = ({ of, n }: { of: string; n: number }) => <ol class="steps">{Array.from({ length: n }, (_, i) => <li key={i}>{t(`help.${of}${i + 1}`)}</li>)}</ol>;

export const Help = ({ version }: { version: string }) => <main>
  <Say title={t("help.title")} text={t("help.text")} />
  <div class="cols even">
    <div class="stack" style="gap:20px">
      <Panel title={t("reload.title")}><p class="muted" style="margin-bottom:12px">{t("reload.why")}</p><Reload more={false} /><p class="small muted gap">{t("help.reloadStart")}</p></Panel>
      <Panel title={t("help.ears")}><ul class="list"><li><b>{t("help.oneEar")}</b><br />{t("help.oneEarText")}</li><li><b>{t("help.bothEars")}</b><br />{t("help.bothEarsText")}</li></ul></Panel>
      <Panel title={t("help.chip")}><Steps of="chip" n={3} /></Panel>
    </div>
    <div class="stack" style="gap:20px">
      <Panel title={t("help.wifi")}><p class="muted" style="margin-bottom:12px">{t("help.wifiText")}</p><Steps of="wifi" n={3} /><div class="gap"><Out href={WIFI[document.documentElement.lang === "de" ? "de" : "en"]}>{t("help.wifiLink")}</Out></div><p class="small muted gap">{t("help.wifiCloud")}</p></Panel>
      <Panel title={t("help.more")}><div class="stack" style="gap:0"><Out href="https://tonies-wiki.revvox.de/docs/tools/teddycloud/setup/test-troubleshooting/">{t("help.trouble")}</Out><Out href="https://tonies-wiki.revvox.de/docs/tools/teddycloud/usage/custom-tags/">{t("help.tags")}</Out><Out href="https://forum.revvox.de/">{t("help.forum")}</Out></div><p class="small muted gap">{t("help.foreign")}</p></Panel>
      <Panel title={t("help.about")}><p class="muted" style="margin-bottom:12px">{t("help.licence", { v: version })}</p><Out href={SOURCE_URL}>{t("help.source")}</Out><p class="small muted gap">{t("help.tools")}</p><p class="small muted gap">{t("help.marks")}</p></Panel>
    </div>
  </div>
</main>;

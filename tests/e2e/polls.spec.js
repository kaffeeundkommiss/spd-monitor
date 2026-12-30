import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const fixturesDir = path.join(import.meta.dirname, "fixtures");

const TAG = 86_400_000;
const tag = (offset) => new Date(Date.now() + offset * TAG).toISOString().slice(0, 10);
const deutsch = (isoTag) => isoTag.split("-").reverse().join(".");

// Wahltermine und Umfrage-Daten werden relativ zu heute gesetzt. Fest eingetragene
// Daten würden sonst mit der Zeit ihre Bedeutung ändern: eine "anstehende" Wahl wird
// irgendwann zur gelaufenen, und eine "frische" Umfrage fällt aus dem Altersfenster.
const TERMIN = { sachsenAnhalt: tag(-1), berlin: tag(13), nrw: tag(230) };
// NRW steht im Fixture fuer den Echtfall: dawum weist keinen Wahltrend mehr aus,
// der gespeicherte Wert (6,2 %) ist eingefroren und darf nicht mehr Leitzahl sein.
const TREND_STAND = { nrwVeraltet: tag(-47), bundFrisch: tag(-2) };

function buildDataFixture() {
  const d = JSON.parse(fs.readFileSync(path.join(fixturesDir, "data.json"), "utf-8"));
  const e = Object.fromEntries(d.ebenen.map((x) => [x.id, x]));

  e["sachsen-anhalt"].wahltermin = TERMIN.sachsenAnhalt;      // gestern -> gelaufen
  e["sachsen-anhalt"].wahlergebnis.datum = TERMIN.sachsenAnhalt;
  e["sachsen-anhalt"].umfragen.rows[0].datum = tag(-120);     // vor der Wahl, in den 180 Tagen
  e["sachsen-anhalt"].umfragen.rows[1].datum = tag(-600);     // ausserhalb der 180 Tage
  // Eine Umfrage nach dem Wahltag: nur sie darf in den Mittelwert eingehen (3,0 %),
  // die 4,0 % von vor der Wahl gehören zur entschiedenen Wahl.
  e["sachsen-anhalt"].umfragen.rows.push({ institut: "Nachwahl (gespeichert)", datum: tag(0), wert: 3.0 });
  e["berlin"].wahltermin = TERMIN.berlin;                     // anstehend, bald
  e["nrw"].wahltermin = TERMIN.nrw;                           // anstehend, spaeter
  e["nrw"].umfragen.rows[0].datum = tag(-28);
  e["bund"].umfragen.rows[0].datum = tag(-17);                // innerhalb der 60 Tage
  e["bund"].umfragen.rows[1].datum = tag(-250);               // ausserhalb der 60 Tage
  e["bund"].wahltrend.stand = TREND_STAND.bundFrisch;         // frisch -> taugt als Leitzahl
  e["nrw"].wahltrend.stand = TREND_STAND.nrwVeraltet;         // zu alt -> Leitzahl faellt zurueck

  return JSON.stringify(d);
}
const dataFixture = buildDataFixture();

const DAWUM_STAND = tag(-1);

function buildDawumFixture() {
  const db = JSON.parse(fs.readFileSync(path.join(fixturesDir, "dawum-live.json"), "utf-8"));
  db.Database.Last_Update = DAWUM_STAND;
  db.Surveys["100"].Date = tag(-13);   // Bund, innerhalb der 60 Tage
  db.Surveys["101"].Date = tag(-250);  // Bund, ausserhalb der 60 Tage
  db.Surveys["200"].Date = tag(-13);   // NRW
  db.Surveys["300"].Date = tag(-13);   // Berlin
  return JSON.stringify(db);
}
const dawumLive = buildDawumFixture();

async function mockDataJson(page) {
  await page.route("**/data.json*", (route) =>
    route.fulfill({ contentType: "application/json", body: dataFixture })
  );
}
/** Seite mit Fixture laden; dawum entweder live oder tot (Fallback auf data.json). */
async function seite(page, { live = false } = {}) {
  await mockDataJson(page);
  await page.route("**://api.dawum.de/**", (route) =>
    live ? route.fulfill({ contentType: "application/json", body: dawumLive }) : route.abort("failed")
  );
  await page.goto("/index.html");
  await page.waitForSelector("#bund-hero .leitzahl .num");
}

test.describe("Kopf und App-Icon", () => {
  test.beforeEach(({ page }) => seite(page));

  test("verweist auf alle Icon-Dateien und das Manifest", async ({ page }) => {
    // Ohne diese Zeilen zeigt "Zum Home-Bildschirm" kein eigenes Icon.
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "manifest.webmanifest");
    // sizes ist wichtig: ohne Angabe wählt iOS unter mehreren Kandidaten unzuverlässig.
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", "icons/apple-touch-icon.png");
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("sizes", "180x180");
    await expect(page.locator('link[rel="apple-touch-icon-precomposed"]')).toHaveCount(1);
    await expect(page.locator('link[rel="icon"][type="image/svg+xml"]')).toHaveAttribute("href", "icons/favicon.svg");
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#000000");
    await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute("content", "SPD-Monitor");
  });

  test("die verlinkten Icon-Dateien sind auch wirklich abrufbar", async ({ page, request }) => {
    for (const pfad of ["icons/favicon.ico", "icons/favicon.svg", "icons/icon.svg",
                        "icons/apple-touch-icon.png",
                        "icons/icon-192.png", "icons/icon-512.png", "manifest.webmanifest"]) {
      const res = await request.get("/" + pfad);
      expect(res.status(), pfad).toBe(200);
    }
  });


  test("zeigt das Stand-Datum aus data.json im Kopf", async ({ page }) => {
    await expect(page.locator("#stand")).toContainText("Aktualisiert");
    await expect(page.locator("header.top .marke img")).toHaveAttribute("src", "icons/icon.svg");
  });
});

test.describe("Bund-Hero", () => {
  test("nimmt den frischen Wahltrend als Leitzahl, mit Δ und Abstand zur letzten Wahl", async ({ page }) => {
    await seite(page);
    await expect(page.locator("#bund-hero .leitzahl .num")).toContainText("4,4");
    await expect(page.locator("#bund-hero .delta .wert")).toContainText("▲ 0,2");
    // 4,4 % gegen 4,3 % (Fixture-Vorwahl); der Abstand wird gerechnet, nicht hinterlegt.
    await expect(page.locator("#bund-hero .chip")).toHaveText(/0,1 Punkte über der Wahl 2025 \(4,3 %\)/);
    await expect(page.locator("#bund-hero .chip")).toHaveClass(/ueber/);
  });

  test("nennt Ø und Spanne der Institute", async ({ page }) => {
    await seite(page);
    const kz = page.locator("#bund-hero .kennzahlen dd");
    await expect(kz.first()).toHaveText("4,2 %");   // nur die frische Zeile zählt
    await expect(kz.last()).toHaveText("4,2–4,2 %");
  });

  test("setzt die Marke beim Ergebnis der letzten Wahl – 4,3 % auf der Skala 0–50 %", async ({ page }) => {
    await seite(page);
    const feld = await page.locator("#bund-hero .skala .feld").boundingBox();
    const mark = await page.locator("#bund-hero .skala .bar .mark").boundingBox();
    expect((mark.x - feld.x) / feld.width).toBeCloseTo(4.3 / 50, 2);
    await expect(page.locator("#bund-hero .skala .marklbl")).toHaveText("Wahl 2025: 4,3 %");
  });

  test("zeichnet den Balken auf derselben Skala 0–50 %", async ({ page }) => {
    await seite(page);
    const bar = await page.locator("#bund-hero .skala .bar").boundingBox();
    const fill = await page.locator("#bund-hero .skala .bar .fill").boundingBox();
    expect(fill.width / bar.width).toBeCloseTo(4.4 / 50, 2);
  });

  test("setzt je einen Punkt pro Einzelumfrage", async ({ page }) => {
    await seite(page);
    await expect(page.locator("#bund-hero .skala .punkt")).toHaveCount(1);
  });

  test("nutzt live abgerufene Umfragen, wenn dawum erreichbar ist", async ({ page }) => {
    await seite(page, { live: true });
    await expect(page.locator("#bund-hero .inst-zeile .nam").first()).toHaveText("Forsa (live)");
    await expect(page.locator("#bund-hero .liste")).toContainText("Live von");
    // Der Wahltrend kommt weiterhin nur aus data.json.
    await expect(page.locator("#bund-hero .leitzahl .num")).toContainText("4,4");
  });

  test("fällt ohne dawum auf die gespeicherten Umfragen zurück", async ({ page }) => {
    await seite(page);
    await expect(page.locator("#bund-hero .inst-zeile .nam").first()).toHaveText("Forsa (gespeichert)");
    await expect(page.locator("#bund-hero .liste")).toContainText("Gespeicherte Umfragen, abgerufen am");
  });

  test("blendet Umfragen ausserhalb des Altersfensters aus", async ({ page }) => {
    await seite(page);
    // Bund hat eine 250 Tage alte Zeile (>60 Tage) neben einer 17 Tage alten.
    await expect(page.locator("#bund-hero .inst-zeile")).toHaveCount(1);
  });
});

test.describe("Anstehende Wahlen", () => {
  test.beforeEach(({ page }) => seite(page));

  test("stehen als Kacheln nach Termin sortiert, Bund gehört nicht dazu", async ({ page }) => {
    const ids = await page.locator(".kachel").evaluateAll((els) => els.map((e) => e.id));
    expect(ids).toEqual(["kachel-berlin", "kachel-nrw"]);
  });

  test("nennen Land, Wahltyp mit Datum und die Tage bis zur Wahl", async ({ page }) => {
    const nrw = page.locator("#kachel-nrw");
    await expect(nrw.locator("h3")).toHaveText("Nordrhein-Westfalen");
    await expect(nrw.locator(".wann")).toContainText("Landtagswahl");
    await expect(nrw.locator(".wann")).toContainText(deutsch(TERMIN.nrw));
    await expect(nrw.locator(".tage")).toHaveText("in 230 T.");
  });

  test("ein veralteter Wahltrend wird nicht zur Leitzahl", async ({ page }) => {
    // NRW: gespeicherter Trend 6,2 % (47 Tage alt), Einzelumfrage 5,3 %.
    const num = page.locator("#kachel-nrw .wert .num");
    await expect(num).toHaveText("5,3 %");
    await expect(num).not.toContainText("6,2");
    await expect(page.locator("#kachel-nrw .hinweis"))
      .toHaveText(`Wahltrend vom ${deutsch(TREND_STAND.nrwVeraltet)} – Aktualisierung prüfen`);
  });

  test("ohne Umfragen und ohne Trend bleibt eine kompakte Kachel", async ({ page }) => {
    const be = page.locator("#kachel-berlin");
    await expect(be).toHaveClass(/leer/);
    await expect(be.locator(".wert .num")).toHaveText("–");
    await expect(be.locator(".pill")).toHaveText("keine Daten");
    await expect(be.locator(".bar")).toHaveCount(0);
    // Ein fehlender Wahltrend ist in den Ländern die Regel: kein gelber Kasten je Kachel.
    await expect(be.locator(".hinweis")).toHaveCount(0);
  });

  test("der Status-Chip nennt die Veränderung zur letzten Wahl", async ({ page }) => {
    // NRW: 5,3 % gegen 5,9 % (Fixture-Vorwahl 2022)
    await expect(page.locator("#kachel-nrw .pill")).toHaveText("−0,6 zur Wahl 2022");
    await expect(page.locator("#kachel-nrw .pill")).toHaveClass(/unter/);
  });

  test("ohne hinterlegte Vorwahl sagt der Chip das, statt zu raten", async ({ page }) => {
    await expect(page.locator("#kachel-berlin .pill")).not.toHaveText(/zur Wahl/);
  });

  test("Balken in Parteifarbe, unabhängig vom Wert", async ({ page }) => {
    const fill = page.locator("#kachel-nrw .bar .fill");
    await expect(fill).toHaveCSS("background-color", "rgb(227, 0, 15)");
  });
});

test.describe("Hinweis zur Datenlage", () => {
  // Wird die Partei in einem Land nicht separat ausgewiesen, soll die Kachel das sagen. "keine Daten" allein sähe nach einer Lücke
  // oder einem Fehler aus.
  const TEXT = "Die Institute weisen die Partei hier nicht separat aus.";
  async function mitHinweis(page, { breite } = {}) {
    const d = JSON.parse(dataFixture);
    d.ebenen.find((e) => e.id === "berlin").datenhinweis = TEXT;
    await page.route("**/data.json*", (route) =>
      route.fulfill({ contentType: "application/json", body: JSON.stringify(d) }));
    await page.route("**://api.dawum.de/**", (route) => route.abort("failed"));
    if (breite) await page.setViewportSize({ width: breite, height: 900 });
    await page.goto("/index.html");
    await page.waitForSelector("#kachel-berlin");
  }

  test("zeigt den Hinweis statt einer nichtssagenden Leermeldung", async ({ page }) => {
    await mitHinweis(page);
    const k = page.locator("#kachel-berlin");
    await expect(k.locator(".notiz")).toHaveText(TEXT);
    await expect(k.locator(".pill")).toHaveText("nicht ausgewiesen");
    await expect(k).not.toContainText("Noch keine Umfragen");
  });

  test("lässt den Wahltrend-Hinweis weg, der hier nur Rauschen wäre", async ({ page }) => {
    // Ohne ausgewiesene Werte kann dawum gar keinen Trend bilden – "Kein Wahltrend
    // hinterlegt" würde fälschlich nach einem Versäumnis klingen.
    await mitHinweis(page);
    await expect(page.locator("#kachel-berlin .hinweis")).toHaveCount(0);
  });

  test("bleibt auch am Handy sichtbar", async ({ page }) => {
    // Die Basis-Zeile wird mobil ausgeblendet; der Hinweis darf das nicht mitmachen.
    await mitHinweis(page, { breite: 390 });
    await expect(page.locator("#kachel-berlin .notiz")).toBeVisible();
  });

  test("eine Ebene mit Werten bekommt keinen Hinweis", async ({ page }) => {
    await mitHinweis(page);
    await expect(page.locator("#kachel-nrw .notiz:not(.duenn)")).toHaveCount(0);
    await expect(page.locator("#kachel-nrw .pill")).not.toHaveText("nicht ausgewiesen");
  });

  test("ohne hinterlegten Hinweis bleibt es bei der bisherigen Darstellung", async ({ page }) => {
    await seite(page);   // Fixture ohne datenhinweis
    await expect(page.locator("#kachel-berlin .notiz")).toHaveCount(0);
    await expect(page.locator("#kachel-berlin .pill")).toHaveText("keine Daten");
    await expect(page.locator("#kachel-berlin .hinweis")).toHaveCount(0);
  });

  test("ein gesetzter Hinweis ist ein brauchbarer Satz", async ({ request }) => {
    // Ein Hinweis ist nur bei Bedarf gesetzt (beim FDP-Monitor etwa fürs Saarland, solange
    // die FDP dort nicht ausgewiesen war). Geprüft wird deshalb nur noch, dass ein vorhandener Hinweis taugt –
    // nicht, dass eine bestimmte Ebene einen hat.
    const d = await (await request.get("/data.json")).json();
    for (const e of d.ebenen)
      if ("datenhinweis" in e) expect(e.datenhinweis.length).toBeGreaterThan(20);
  });
});

test.describe("Gelaufene Wahlen", () => {
  test.beforeEach(({ page }) => seite(page));

  test("stehen in der Tabelle, nicht bei den anstehenden", async ({ page }) => {
    await expect(page.locator("#kachel-sachsen-anhalt")).toHaveCount(0);
    await expect(page.locator("#zeile-sachsen-anhalt")).toHaveCount(1);
  });

  test("zeigen das amtliche Ergebnis, nicht einen Umfragemittelwert", async ({ page }) => {
    // Fixture: Ergebnis 3,8 %, Vorwahlumfrage 4,0 %, Nachwahlumfrage 3,0 %.
    const zellen = page.locator("#zeile-sachsen-anhalt td");
    await expect(zellen.nth(0)).toHaveText("Sachsen-Anhalt");
    await expect(zellen.nth(1)).toHaveText(deutsch(TERMIN.sachsenAnhalt));
    await expect(zellen.nth(2)).toContainText("3,8 %");
    await expect(page.locator("#zeile-sachsen-anhalt td.vgl")).toHaveText("−2,6");  // gegen 6,4 % (2021)
  });

  test("der Balken folgt dem Ergebnis auf derselben Skala", async ({ page }) => {
    const bar = await page.locator("#zeile-sachsen-anhalt .bar").boundingBox();
    const fill = await page.locator("#zeile-sachsen-anhalt .bar .fill").boundingBox();
    expect(fill.width / bar.width).toBeCloseTo(3.8 / 50, 2);
  });

  test("eine abgeschlossene Wahl holt keine Umfragen mehr", async ({ page }) => {
    // Das amtliche Ergebnis ersetzt sie: weder die gespeicherten noch die Nachwahl-
    // umfrage aus dem Fixture dürfen noch ausgewertet werden.
    await expect(page.locator("#zeile-sachsen-anhalt td.abstand")).toHaveAttribute("title", "");
  });

  test("fragt dawum gar nicht erst ab, wenn jede Wahl gelaufen ist", async ({ page }) => {
    let abgefragt = false;
    const nurGelaufene = JSON.parse(dataFixture);
    nurGelaufene.ebenen = nurGelaufene.ebenen.filter((e) => e.id === "sachsen-anhalt");
    await page.route("**/data.json*", (route) =>
      route.fulfill({ contentType: "application/json", body: JSON.stringify(nurGelaufene) }));
    await page.route("**://api.dawum.de/**", (route) => { abgefragt = true; route.abort("failed"); });
    await page.goto("/index.html");
    await expect(page.locator("#zeile-sachsen-anhalt")).toHaveCount(1);
    expect(abgefragt).toBe(false);
  });

  test("ein vorläufiges Ergebnis wird mit Sternchen gekennzeichnet", async ({ page }) => {
    const vorlaeufig = JSON.parse(dataFixture);
    vorlaeufig.ebenen.find((e) => e.id === "sachsen-anhalt").wahlergebnis.vorlaeufig = true;
    await page.route("**/data.json*", (route) =>
      route.fulfill({ contentType: "application/json", body: JSON.stringify(vorlaeufig) })
    );
    await page.goto("/index.html");
    await expect(page.locator("#zeile-sachsen-anhalt td.erg")).toContainText("3,8 % *");
    await expect(page.locator("#gelaufen-tabelle")).toContainText("vorläufiges amtliches Ergebnis");
    // Solange nur vorläufig, läuft die Abfrage weiter – und dann zählt für den Ø nur
    // die Umfrage nach dem Wahltag (3,0 %), nicht die 4,0 % von davor.
    await expect(page.locator("#zeile-sachsen-anhalt td.abstand"))
      .toHaveAttribute("title", "Ø der Umfragen nach der Wahl: 3,0 %");
  });
});

test.describe("Mobil", () => {
  test.use({ viewport: { width: 390, height: 900 } });

  test("klappt die Institutsliste hinter einen Button", async ({ page }) => {
    await seite(page);
    const details = page.locator("#insts");
    await expect(details).toHaveJSProperty("open", false);
    await expect(details.locator("summary")).toBeVisible();
    await details.locator("summary").click();
    await expect(details).toHaveJSProperty("open", true);
  });

  test("die Seite scrollt nicht quer", async ({ page }) => {
    await seite(page);
    const ueberlauf = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(ueberlauf).toBeLessThanOrEqual(1);
  });
});

test("auf dem Desktop ist die Institutsliste offen", async ({ page }) => {
  await seite(page);
  await expect(page.locator("#insts")).toHaveJSProperty("open", true);
});

test.describe("Leere Seite verhindern", () => {
  // index.html und monitor-utils.js gehören zusammen. Liefert ein Cache die alte
  // Skriptdatei zur neuen Seite, fehlen Funktionen – ohne Absicherung bliebe die
  // Seite vollständig leer, ohne jeden Hinweis.
  const veraltet = (quelltext) =>
    quelltext.replace(/, gruppiereEbenen, tageBis, vergleichText, wahlAbgeschlossen };/, " };");

  test("lädt eine veraltete Skriptdatei selbsttätig neu und rendert trotzdem", async ({ page }) => {
    const fehler = [];
    page.on("pageerror", (e) => fehler.push(e.message));
    await mockDataJson(page);
    await page.route("**://api.dawum.de/**", (r) => r.abort("failed"));
    let ersterAbruf = true;
    await page.route("**/monitor-utils.js*", async (route) => {
      if (!ersterAbruf) return route.continue();   // der Nachlade-Versuch bekommt die echte Datei
      ersterAbruf = false;
      const res = await route.fetch();
      return route.fulfill({ contentType: "text/javascript", body: veraltet(await res.text()) });
    });
    await page.goto("/index.html");
    await expect(page.locator("#bund-hero .leitzahl .num")).toContainText("4,4");
    await expect(page.locator(".kachel")).toHaveCount(2);
    expect(fehler).toEqual([]);
  });

  test("zeigt eine Erklärung statt einer weissen Seite, wenn das Nachladen nicht hilft", async ({ page }) => {
    await mockDataJson(page);
    await page.route("**://api.dawum.de/**", (r) => r.abort("failed"));
    await page.route("**/monitor-utils.js*", (r) =>
      r.fulfill({ contentType: "text/javascript", body: "window.MonitorUtils={};" }));
    await page.goto("/index.html");
    await expect(page.locator("#bund-hero .fehler")).toContainText("konnte nicht geladen werden");
    await expect(page.locator("#bund-hero .fehler")).toContainText("neu laden");
  });

  test("die Skriptdatei wird versioniert geladen", async ({ page }) => {
    // Ohne ?v= kann eine neue Seite mit einer alten Skriptdatei gepaart werden.
    await seite(page);
    const src = await page.locator('script[src*="monitor-utils.js"]').first().getAttribute("src");
    expect(src).toMatch(/monitor-utils\.js\?v=\d+/);
  });
});

// Zahl der Monatsersten im Fenster (heute − tage, heute], in UTC wie die Grafik.
// Unabhängig von der Seitenlogik gezählt: Tag für Tag, ob es der Erste eines Monats ist.
function monatsgrenzenImFenster(tage) {
  const jetzt = new Date();
  const x1 = Date.UTC(jetzt.getUTCFullYear(), jetzt.getUTCMonth(), jetzt.getUTCDate());
  let n = 0;
  for (let i = 0; i < tage; i++) if (new Date(x1 - i * 864e5).getUTCDate() === 1) n++;
  return n;
}

test.describe("Zeitverlauf Bund", () => {
  // Die Zeitreihe steht in data.json; die Routine holt sie wöchentlich aus der
  // vollständigen dawum-Datenbank. Der Browser lädt sie nicht selbst nach.
  const T = (o) => tag(o);
  function fixtureMitVerlauf(extra = {}) {
    const d = JSON.parse(dataFixture);
    const bund = d.ebenen.find((e) => e.id === "bund");
    bund.verlauf_tage = 90;
    bund.verlauf = {
      stand: T(-1), tage: 90,
      rows: [
        { institut: "Allensbach", datum: T(-60), wert: 3.0 },
        { institut: "GMS", datum: T(-30), wert: 4.0 },
        { institut: "INSA", datum: T(-3), wert: 5.0 },
        { institut: "Forsa", datum: T(-3), wert: 3.0 },
        { institut: "Uralt", datum: T(-200), wert: 9.9 },   // ausserhalb der 90 Tage
        ...(extra.rows || []),
      ],
    };
    if (extra.nurJung)
      bund.verlauf.rows = ["INSA", "Forsa", "Ipsos", "GMS"].map((institut, i) =>
        ({ institut, datum: T(-2 - i * 3), wert: 4.0 }));
    if (extra.leer) delete bund.verlauf;
    return JSON.stringify(d);
  }
  async function mitVerlauf(page, extra) {
    await page.route("**/data.json*", (route) =>
      route.fulfill({ contentType: "application/json", body: fixtureMitVerlauf(extra) }));
    await page.route("**://api.dawum.de/**", (route) => route.abort("failed"));
    await page.goto("/index.html");
    await page.waitForSelector("#bund-verlauf");
  }

  test("steht zwischen dem Bund-Hero und den anstehenden Wahlen", async ({ page }) => {
    await mitVerlauf(page);
    const reihenfolge = await page.locator("main > section").evaluateAll((s) => s.map((e) => e.id));
    expect(reihenfolge).toEqual(["seit-letzter", "bund-hero", "bund-verlauf", "anstehend", "gelaufen", "mehr-wahlen"]);
  });

  test("zeichnet je einen Punkt pro Einzelumfrage im Fenster", async ({ page }) => {
    await mitVerlauf(page);
    // 4 Umfragen in 90 Tagen; die 200 Tage alte zählt nicht. Dazu kommt die Kugel
    // des Tooltips, die zunächst verborgen ist.
    const punkte = page.locator('#verlauf-chart circle[fill-opacity="0.6"]');
    await expect(punkte).toHaveCount(4);
  });

  test("zieht eine Linie und beschriftet ihren Endwert", async ({ page }) => {
    await mitVerlauf(page);
    await expect(page.locator("#verlauf-chart path")).toHaveCount(1);
    // Letzter Tag: INSA 5,0 und Forsa 3,0 im 14-Tage-Fenster -> 4,0 %
    await expect(page.locator("#verlauf-chart text", { hasText: /^4,0 %$/ })).toHaveCount(1);
  });

  test("die y-Achse spannt nur den Wertebereich samt letzter Wahl, nicht ab 0 %", async ({ page }) => {
    await mitVerlauf(page);
    // Werte 3,0 bis 5,0 %: Achse von 2 bis 6 %, die letzte Wahl (4,3 %) liegt im Bild.
    await expect(page.locator("#verlauf-chart text", { hasText: /^0 %$/ })).toHaveCount(0);
    await expect(page.locator("#verlauf-chart text", { hasText: /^2 %$/ })).toHaveCount(1);
    await expect(page.locator("#verlauf-chart text", { hasText: /^6 %$/ })).toHaveCount(1);
  });

  test("markiert die letzte Bundestagswahl gestrichelt und beschriftet sie", async ({ page }) => {
    await mitVerlauf(page);
    await expect(page.locator("#verlauf-chart text", { hasText: "Wahl 2025 (amtlich): 4,3 %" })).toHaveCount(1);
    await expect(page.locator('#verlauf-chart line[stroke-dasharray]')).toHaveCount(1);
  });

  test("nennt Quelle und Rechenweise unter dem Diagramm", async ({ page }) => {
    await mitVerlauf(page);
    const q = page.locator("#bund-verlauf .fv-quelle");
    await expect(q).toContainText("14-Tage-Mittel ungewichtet");
    await expect(q.locator('a[href*="dawum.de"]')).toHaveCount(1);
  });

  test("zeigt im Tooltip Datum, Mittel und die Institute des Tages", async ({ page }) => {
    await mitVerlauf(page);
    const svg = page.locator("#verlauf-chart svg");
    const box = await svg.boundingBox();
    // Die Interaktionsfläche endet am rechten Rand des Plotbereichs, nicht am SVG-Rand:
    // dort liegt der Platz für die Endbeschriftung.
    await svg.hover({ position: { x: box.width * 0.88, y: box.height / 2 } });
    const tip = page.locator(".fv-tip");
    await expect(tip).toBeVisible();
    await expect(tip).toContainText(deutsch(T(-3)));
    await expect(tip).toContainText("14-Tage-Mittel: 4,0 %");
    await expect(tip).toContainText("INSA: 5,0 %");
    await expect(tip).toContainText("Forsa: 3,0 %");
  });

  test("sagt Bescheid statt abzubrechen, wenn keine Zeitreihe da ist", async ({ page }) => {
    await mitVerlauf(page, { leer: true });
    await expect(page.locator("#verlauf-chart")).toHaveText("Zeitverlauf derzeit nicht verfügbar.");
    // Der Rest der Seite muss davon unberührt bleiben.
    await expect(page.locator("#bund-hero .leitzahl .num")).toContainText("4,4");
    await expect(page.locator(".kachel")).toHaveCount(2);
  });

  test("nimmt live geholte Umfragen dazu, ohne sie doppelt zu zählen", async ({ page }) => {
    // dawum liefert dieselbe Forsa-Umfrage, die schon gespeichert ist, plus eine neue.
    await page.route("**/data.json*", (route) =>
      route.fulfill({ contentType: "application/json", body: fixtureMitVerlauf() }));
    await page.route("**://api.dawum.de/**", (route) =>
      route.fulfill({ contentType: "application/json", body: dawumLive }));
    await page.goto("/index.html");
    await page.waitForSelector("#verlauf-chart svg");
    // dawum-live kennt eine Bund-Umfrage im Fenster und eine 250 Tage alte.
    // Gespeichert sind 4 im Fenster -> 5 Punkte, keine Dublette.
    await expect(page.locator('#verlauf-chart circle[fill-opacity="0.6"]')).toHaveCount(5);
  });

  test("spannt die Achse über das ganze Fenster, nicht nur über die vorhandenen Daten", async ({ page }) => {
    // Gemeldet: Die x-Achse zeigte nur "Okt". Ursache war, dass sie beim ersten
    // vorhandenen Datenpunkt begann – lagen nur junge Umfragen vor, blieb eine
    // einzige Monatsgrenze übrig und die Grafik war zeitlich nicht einzuordnen.
    await mitVerlauf(page, { nurJung: true });
    const monate = (await page.locator("#verlauf-chart text").allTextContents())
      .filter((t) => /^(Jan|Feb|Mär|Apr|Mai|Jun|Jul|Aug|Sep|Okt|Nov|Dez)/.test(t));
    // Wie viele Monatsgrenzen ein 90-Tage-Fenster enthält, hängt vom Kalender ab (2 oder 3).
    // Fest „mindestens 3“ scheiterte z. B. am 30.12.2026 (Fenster 01.10.–30.12.: nur Nov und Dez).
    expect(monate.length).toBe(monatsgrenzenImFenster(90));
    expect(monate.length).toBeGreaterThanOrEqual(2);
  });

  test("zieht an jeder Monatsgrenze eine Hilfslinie", async ({ page }) => {
    await mitVerlauf(page);
    // Waagerechte Gitterlinien gibt es ohnehin; hier zählen die senkrechten.
    const senkrecht = await page.locator("#verlauf-chart line").evaluateAll(
      (ls) => ls.filter((l) => l.getAttribute("x1") === l.getAttribute("x2")
        && l.getAttribute("visibility") !== "hidden").length);
    expect(senkrecht).toBe(monatsgrenzenImFenster(90));
  });

  test("nennt den Zeitraum in der Unterzeile", async ({ page }) => {
    await mitVerlauf(page);
    await expect(page.locator("#verlauf-sub")).toContainText("letzte 90 Tage");
  });

  test.describe("mobil", () => {
    test.use({ viewport: { width: 390, height: 900 } });

    test("die Achsenbeschriftungen überlappen einander nicht", async ({ page }) => {
      // "26.07." und "Aug" standen am Fensteranfang übereinander und ergaben "2Aug7.".
      await mitVerlauf(page);
      const svg = await page.locator("#verlauf-chart svg").boundingBox();
      const kaesten = (await page.locator("#verlauf-chart text").all());
      const unten = [];
      for (const t of kaesten) {
        const b = await t.boundingBox();
        if (b && b.y > svg.y + svg.height - 24) unten.push(b);   // nur die x-Achse
      }
      unten.sort((a, b) => a.x - b.x);
      for (let i = 1; i < unten.length; i++)
        expect(unten[i].x, `Beschriftung ${i} überlappt die vorige`)
          .toBeGreaterThanOrEqual(unten[i - 1].x + unten[i - 1].width - 0.5);
    });

    test("bleibt lesbar und sprengt die Seite nicht", async ({ page }) => {
      await mitVerlauf(page);
      const svg = page.locator("#verlauf-chart svg");
      await expect(svg).toBeVisible();
      const ueberlauf = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(ueberlauf).toBeLessThanOrEqual(1);
    });

    test("der Tooltip weicht nach unten aus und bleibt im Diagramm", async ({ page }) => {
      await mitVerlauf(page);
      const svg = page.locator("#verlauf-chart svg");
      const box = await svg.boundingBox();
      await svg.hover({ position: { x: box.width / 2, y: box.height * 0.2 } });
      const tip = await page.locator(".fv-tip").boundingBox();
      const chart = await page.locator("#verlauf-chart").boundingBox();
      expect(tip.y).toBeGreaterThanOrEqual(chart.y - 1);
      expect(tip.y + tip.height).toBeLessThanOrEqual(chart.y + chart.height + 1);
    });
  });
});

// Umfragewerte, Wahlergebnisse und Zeitverlauf dürfen nicht verwechselt werden:
// jeder Abschnitt trägt ein Kennzeichen als Text, Kacheln und Tabelle zusätzlich je Wert.
test.describe("Kennzeichnung der Diagramme", () => {
  test("Umfragen und amtliche Ergebnisse sind je Abschnitt gekennzeichnet", async ({ page }) => {
    await seite(page);
    await expect(page.locator("#bund-hero .art")).toHaveText("Umfragen");
    await expect(page.locator("#bund-verlauf .art")).toHaveText("Umfragen");
    await expect(page.locator("#anstehend .art")).toHaveText("Umfragen");
    await expect(page.locator("#gelaufen .art")).toHaveText("Amtliche Ergebnisse");
    await expect(page.locator("#gelaufen-tabelle thead")).toContainText("Ergebnis (amtl.)");
    await expect(page.locator("#anstehend .kachel .wart").first()).toContainText("Umfrage");
  });

  test("die Quelle der Kacheln nennt den Stand", async ({ page }) => {
    await seite(page);
    await expect(page.locator("#anstehend .quelle")).toContainText("Stand");
  });
});

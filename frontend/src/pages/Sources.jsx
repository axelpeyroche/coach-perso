import { useState, useEffect, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import Card from "../components/Card";
import Page from "../components/Page";
import ConfirmDialog from "../components/ConfirmDialog";
import {
  importerFichierActivites, getImportToken, regenererImportToken,
  getAnalyseToken, regenererAnalyseToken, exporterCarnet, urlApiAbsolue,
  getClaudeToken, regenererClaudeToken, importerTraces,
  getNuitsImportees, effacerNuitsImportees,
  getIntervals, connecterIntervals, deconnecterIntervals, synchroIntervals, historiqueIntervals,
  choisirMontre, diagnostiquerIntervals,
} from "../api";
import { useAuth } from "../AuthContext";
import { appuie, pluriel } from "../carnet";
import { IAS, promptAnalyse } from "../ia";

function useCopie() {
  const [copie, setCopie] = useState(null);
  const copier = (texte, cle = "x") =>
    navigator.clipboard.writeText(texte).then(() => { setCopie(cle); setTimeout(() => setCopie(null), 2000); });
  return [copie, copier];
}

function Code({ children }) {
  return (
    <code className="block flex-1 min-w-0 tuile px-3 py-2 text-[12px] font-mono text-label break-all">
      {children}
    </code>
  );
}

function invaliderCarnet(qc) {
  ["activites", "stats-carnet", "objectifs", "mesures", "plan", "carte-traces", "analyses", "forme-jour", "records"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
}

function telecharger(contenu, nom, type) {
  const url = URL.createObjectURL(new Blob([contenu], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nom;
  a.click();
  URL.revokeObjectURL(url);
}

// En-tête de bloc façon Réglages : pictogramme carré coloré + titre
function Bloc({ id, icone, couleur, titre, sousTitre, children }) {
  return (
    <div id={id} className="scroll-mt-4">
      <Card pad={false}>
        <div className="flex items-center gap-3 px-4 pt-4 pb-3">
          <span className="w-[30px] h-[30px] rounded-[8px] flex items-center justify-center text-[16px] shrink-0"
            style={{ backgroundColor: couleur }}>{icone}</span>
          <div className="min-w-0">
            <h3 className="text-[17px] font-semibold leading-5">{titre}</h3>
            {sousTitre && <p className="text-[13px] text-label-2">{sousTitre}</p>}
          </div>
        </div>
        <div className="px-4 pb-4 space-y-3 text-[15px] text-label">{children}</div>
      </Card>
    </div>
  );
}

// Sous-bloc gris (option, encadré)
function Option({ titre, children }) {
  return (
    <div className="tuile p-3.5 space-y-2">
      {titre && <p className="text-[15px] font-semibold">{titre}</p>}
      {children}
    </div>
  );
}

const btn = "btn-gris btn-sm";
const btnP = "btn-primaire btn-sm";
const lienDanger = "text-[13px] text-ios-red active:opacity-50";

// ── Guide Intervals.icu : compte, téléphone, Apple Santé ───────────────────
function Etape({ n, titre, children }) {
  return (
    <div className="flex gap-3">
      <span className="w-6 h-6 shrink-0 rounded-full bg-brand text-white text-[13px] font-semibold flex items-center justify-center chiffres">{n}</span>
      <div className="flex-1 min-w-0 space-y-1">
        <p className="text-[15px] font-semibold leading-6">{titre}</p>
        <div className="text-[13px] text-label-2 space-y-1">{children}</div>
      </div>
    </div>
  );
}

const lienExt = "text-brand font-medium";

const MONTRES = [
  { id: "apple", nom: "Apple Watch", icone: "" },
  { id: "garmin", nom: "Garmin", icone: "🔺" },
  { id: "coros", nom: "Coros", icone: "🔷" },
  { id: "polar", nom: "Polar", icone: "🔴" },
  { id: "suunto", nom: "Suunto", icone: "⬛" },
  { id: "android", nom: "Montre Android", icone: "🤖", detail: "Samsung, Huawei, Pixel…" },
  { id: "autre", nom: "Autre", icone: "⌚" },
];
const MARQUES_CONNECTEES = ["garmin", "coros", "polar", "suunto"];
const nomMontre = (id) => MONTRES.find((m) => m.id === id)?.nom ?? "ta montre";

function ChoixMontre({ valeur, onChoix, enCours }) {
  return (
    <div className="space-y-2">
      <p className="text-[15px] font-semibold">Quelle montre as-tu ?</p>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        {MONTRES.map((m) => (
          <button key={m.id} type="button" disabled={enCours} onClick={() => onChoix(m.id)}
            className={`tuile p-3 text-left transition active:opacity-60 ${valeur === m.id ? "ring-2 ring-brand" : ""}`}>
            <span className="block text-[20px] leading-6">{m.icone}</span>
            <span className="block text-[15px] font-semibold">{m.nom}</span>
            {m.detail && <span className="block text-[12px] text-label-2">{m.detail}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

function GuideIntervals({ montre }) {
  const marque = nomMontre(montre);
  let n = 1;
  return (
    <div className="space-y-4">
      <p className="text-[13px] text-label-2">
        Intervals.icu est un service gratuit qui récupère les séances de ta montre (avec tracé GPS, FC, allure, dénivelé)
        et les données de forme. Le carnet va ensuite les chercher automatiquement.
      </p>
      <Etape n={n++} titre="Crée ton compte Intervals.icu (gratuit)">
        <p>Va sur <a className={lienExt} href="https://intervals.icu" target="_blank" rel="noreferrer">intervals.icu ↗</a>,
          {appuie} <em>Sign up</em> et inscris-toi par e-mail ou avec Google. Indique ton sport principal, ta FC max et ton poids
          quand il te les demande (modifiables ensuite dans <em>Settings</em>).</p>
      </Etape>
      {montre === "apple" && (
        <>
          <Etape n={n++} titre="Installe Intervals.icu Companion sur l'iPhone">
            <p>Télécharge l'app gratuite <a className={lienExt} href="https://apps.apple.com/app/id6739638454" target="_blank" rel="noreferrer">Intervals.icu Companion ↗</a> sur
              l'App Store, ouvre-la et connecte-toi avec ton compte Intervals.icu.</p>
          </Etape>
          <Etape n={n++} titre="Active la synchronisation Apple Santé">
            <p>Dans l'app Companion, ouvre l'onglet <em>Apple Health</em> et autorise l'accès à Santé quand iOS le demande
              (laisse tout coché : entraînements, fréquence cardiaque, VFC, sommeil, poids).</p>
            <p>Active la synchro des entraînements <em>Apple → Intervals.icu</em> (et les tours/laps si tu veux le détail
              des fractions).</p>
            <p>Dans Réglages iPhone → Companion, laisse l'<em>Actualisation en arrière-plan</em> et les notifications activées.
              iOS limite la lecture de Santé quand le téléphone est verrouillé : si une séance tarde, ouvre l'app Companion
              quelques secondes.</p>
          </Etape>
        </>
      )}
      {MARQUES_CONNECTEES.includes(montre) && (
        <Etape n={n++} titre={`Connecte ton compte ${marque}`}>
          <p>Sur intervals.icu (version web) : <em>Settings</em> → <em>Connections</em> → <em>{marque}</em>, puis connecte-toi
            avec ton compte {marque}. Coche l'import des séances et, s'il est proposé, celui des données de bien-être
            (sommeil, FC au repos, VFC).</p>
          <p>Ensuite, rien à faire : chaque séance synchronisée avec l'app {marque} arrive sur Intervals.icu quelques minutes plus tard.</p>
        </Etape>
      )}
      {montre === "android" && (
        <Etape n={n++} titre="Relie ta montre à Intervals.icu">
          <p>Si ta marque apparaît dans intervals.icu → <em>Settings</em> → <em>Connections</em>, connecte-la directement.
            Sinon, l'app Health Sync (Android) fait le pont entre Samsung Health, Huawei Santé, Google Fit… et Intervals.icu
            (essai gratuit puis payante).</p>
        </Etape>
      )}
      {(!montre || montre === "autre") && (
        <Etape n={n++} titre="Relie ta montre à Intervals.icu">
          <p>Sur intervals.icu : <em>Settings</em> → <em>Connections</em>, connecte le service de ta montre (Garmin Connect, Coros,
            Polar, Suunto, Wahoo, Zwift…). Avec un iPhone, l'app Intervals.icu Companion envoie tout ce qui est dans Apple Santé.</p>
        </Etape>
      )}
      <Etape n={n++} titre="Relie Intervals.icu au carnet">
        <p>Sur intervals.icu (version web) : <em>Settings</em> → <em>Developer Settings</em> → <em>API Key</em> → génère la clé.
          L'identifiant d'athlète (« i » suivi de chiffres) est affiché juste au-dessus. Colle-les ci-dessous : la première
          synchro récupère les 60 derniers jours.</p>
      </Etape>
    </div>
  );
}

// ── Diagnostic : ce que la montre envoie vraiment au carnet ────────────────
const PASTILLE = {
  ok: { signe: "✓", classe: "bg-ios-green" },
  partiel: { signe: "!", classe: "bg-ios-orange" },
  absent: { signe: "✕", classe: "bg-ios-red" },
  erreur: { signe: "✕", classe: "bg-ios-red" },
};
const BANDEAU = { ok: "text-ios-green", partiel: "text-ios-orange", probleme: "text-ios-red" };

function Diagnostic({ auto = false, onSynchro, synchroEnCours }) {
  const diag = useMutation({ mutationFn: diagnostiquerIntervals });
  const lance = useRef(false);
  useEffect(() => {
    if (auto && !lance.current) { lance.current = true; diag.mutate(); }
  }, [auto]); // eslint-disable-line react-hooks/exhaustive-deps
  const d = diag.data;

  return (
    <div className="tuile p-3.5 space-y-3">
      <div>
        <p className="text-[15px] font-semibold">Ce que reçoit le carnet</p>
        <p className="text-[13px] text-label-2">Séances, tracés, FC, sommeil, forme : vérifie point par point ce qui arrive.</p>
      </div>
      <button className="btn-teinte w-full" disabled={diag.isPending} onClick={() => diag.mutate()}>
        {diag.isPending ? "Diagnostic en cours…" : d ? "Relancer le diagnostic" : "Diagnostiquer ma connexion"}
      </button>
      {diag.isError && (
        <p className="text-[13px] text-ios-red">{diag.error?.response?.data?.detail?.toString?.() ?? "Diagnostic impossible, réessaie."}</p>
      )}
      {d && (
        <div className="space-y-2">
          <p className={`text-[15px] font-semibold ${BANDEAU[d.resume.etat]}`}>{d.resume.texte}</p>
          <ul className="space-y-2.5">
            {d.points.map((p) => (
              <li key={p.id} className="flex gap-2.5">
                <span className={`w-5 h-5 mt-0.5 shrink-0 rounded-full text-white text-[12px] font-bold flex items-center justify-center ${
                  p.facultatif && p.statut === "absent" ? "bg-label-3" : PASTILLE[p.statut].classe}`}>
                  {PASTILLE[p.statut].signe}
                </span>
                <div className="flex-1 min-w-0 text-[13px]">
                  <p className="text-[15px] font-medium text-label">
                    {p.titre}{p.facultatif && <span className="text-[12px] font-normal text-label-2"> · facultatif</span>}
                  </p>
                  <p className="text-label-2 chiffres">{p.detail}</p>
                  {p.conseil && <p className="text-label mt-0.5">{p.conseil}</p>}
                  {p.action === "synchro" && onSynchro && (
                    <button className="btn-gris btn-sm mt-1.5" disabled={synchroEnCours}
                      onClick={async () => { try { await onSynchro(); } finally { diag.mutate(); } }}>
                      {synchroEnCours ? "Synchro en cours…" : "Synchroniser maintenant"}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <p className="text-[12px] text-label-2">
            Le diagnostic lit seulement : il ne modifie rien, ni dans le carnet ni sur Intervals.icu.
            {d.montre ? ` Conseils adaptés à : ${nomMontre(d.montre)}.` : ""}
          </p>
        </div>
      )}
    </div>
  );
}

// ── Import fichier ──────────────────────────────────────────────────────────
function BlocFichier() {
  const qc = useQueryClient();
  const input = useRef(null);
  const [res, setRes] = useState(null);
  const imp = useMutation({
    mutationFn: importerFichierActivites,
    onSuccess: (r) => { setRes({ ok: true, ...r }); invaliderCarnet(qc); },
    onError: (e) => setRes({ ok: false, msg: e?.response?.data?.detail ?? "Import impossible" }),
  });

  return (
    <Bloc icone="📄" couleur="#8E8E9333" titre="Fichier CSV" sousTitre="Strava, export du carnet ou CSV générique">
      <div className="space-y-3">
        <p>Formats reconnus :</p>
        <ul className="list-disc pl-5 text-[13px] space-y-1 text-label-2">
          <li><strong>Export Strava</strong> : strava.com → Paramètres → Mon compte → « Télécharger ou supprimer votre compte » → <em>Demander une archive</em>. Dans le zip reçu par mail, prends <code>activities.csv</code>.</li>
          <li><strong>CSV générique</strong> (séparateur <code>;</code> ou <code>,</code>) avec au moins une colonne <code>date</code>/<code>debut</code>, et idéalement <code>sport</code>, <code>titre</code>, <code>duree_min</code> ou <code>duree_sec</code>, <code>distance_km</code>, <code>dplus_m</code>, <code>fc_moyenne_bpm</code>, <code>rpe</code>, <code>notes</code>, <code>id_externe</code> (identifiant unique : évite les doublons si tu réimportes). L'export CSV du carnet est réimportable.</li>
        </ul>
        <p className="text-[13px] text-label-2">Réimporter un fichier ne crée pas de doublons : les activités déjà présentes sont mises à jour ou fusionnées.</p>
        <input ref={input} type="file" accept=".csv,text/csv" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) { setRes(null); imp.mutate(f); } e.target.value = ""; }} />
        <button className="btn-primaire w-full" disabled={imp.isPending} onClick={() => input.current?.click()}>
          {imp.isPending ? "Import en cours…" : "Choisir un fichier"}
        </button>
        {res && (res.ok ? (
          <p className="text-[13px] text-ios-green">
            {res.source === "mesures"
              ? `✓ ${pluriel(res.lignes, "mesure de forme lue", "mesures de forme lues")} : ${pluriel(res.cree, "ajoutée")}, ${pluriel(res.maj, "mise à jour", "mises à jour")}, ${pluriel(res.ignore, "ignorée")}`
              : `✓ ${pluriel(res.lignes, "ligne lue", "lignes lues")} (${res.source}) : ${pluriel(res.cree, "ajoutée")}, ${pluriel(res.maj + res.fusion, "mise à jour", "mises à jour")}, ${pluriel(res.inchange, "inchangée")}`}
          </p>
        ) : <p className="text-[13px] text-ios-red">{String(res.msg)}</p>)}
      </div>
    </Bloc>
  );
}

// ── Nuits importées hors Intervals.icu (fonction retirée) ──────────────────
// Visible seulement s'il en reste : l'effacement rend la main au sommeil d'Intervals.icu.
function BlocNuitsImportees() {
  const qc = useQueryClient();
  const [confirme, setConfirme] = useState(false);
  const { data } = useQuery({ queryKey: ["nuits-importees"], queryFn: getNuitsImportees });
  const eff = useMutation({
    mutationFn: effacerNuitsImportees,
    onSuccess: () => { qc.setQueryData(["nuits-importees"], { nuits: 0 }); invaliderCarnet(qc); },
  });
  if (!data?.nuits) return null;
  const jour = (d) => new Date(d).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
  return (
    <Bloc icone="🌙" couleur="#5856D626" titre="Nuits importées de Santé" sousTitre={`${pluriel(data.nuits, "nuit")} du ${jour(data.du)} au ${jour(data.au)}`}>
      <p className="text-[13px] text-label-2">Ces nuits viennent de l'export Santé, qui n'est plus utilisé : leur durée et leur score
        remplacent encore ceux d'Intervals.icu. Efface-les pour que tout le sommeil vienne d'Intervals.icu.</p>
      <button className="btn-gris w-full text-ios-red" disabled={eff.isPending} onClick={() => setConfirme(true)}>
        {eff.isPending ? "Effacement…" : "Effacer ces nuits"}
      </button>
      {eff.isError && <p className="text-[13px] text-ios-red">Effacement impossible, réessaie.</p>}
      <ConfirmDialog open={confirme} title="Effacer les nuits importées ?" danger confirmLabel="Effacer"
        message="La durée et le score de ces nuits sont retirés, puis le sommeil de ces jours est relu sur Intervals.icu."
        onConfirm={() => { setConfirme(false); eff.mutate(); }} onCancel={() => setConfirme(false)} />
    </Bloc>
  );
}

// ── Tracés GPS (export Santé) ──────────────────────────────────────────────
const RE_POINT = /<trkpt\s+([^>]*)>([\s\S]*?)<\/trkpt>/g;
const attr = (txt, nom) => { const m = txt.match(new RegExp(`${nom}="([^"]+)"`)); return m ? Number(m[1]) : NaN; };

// Lit un GPX et l'allège : un point tous les 10 m (le dernier est toujours gardé).
function lireGpx(texte) {
  const bruts = [];
  for (const [, attrs, corps] of texte.matchAll(RE_POINT)) {
    const lat = attr(attrs, "lat"), lon = attr(attrs, "lon");
    const t = Date.parse(corps.match(/<time>([^<]+)<\/time>/)?.[1]);
    const ele = Number(corps.match(/<ele>([^<]+)<\/ele>/)?.[1]);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(t)) bruts.push([lat, lon, Number.isFinite(ele) ? ele : null, t]);
  }
  if (bruts.length < 2) return null;
  const t0 = bruts[0][3];
  const points = [];
  let dernier = null;
  bruts.forEach((p, i) => {
    if (dernier && i < bruts.length - 1) {
      const dx = (p[1] - dernier[1]) * Math.cos((p[0] * Math.PI) / 180) * 111320;
      const dy = (p[0] - dernier[0]) * 111320;
      if (Math.hypot(dx, dy) < 10) return;
    }
    points.push([+p[0].toFixed(6), +p[1].toFixed(6), p[2] == null ? null : +p[2].toFixed(1), Math.round((p[3] - t0) / 1000)]);
    dernier = p;
  });
  return { debut: new Date(t0).toISOString(), points };
}

function BlocTraces() {
  const qc = useQueryClient();
  const fichiers = useRef(null);
  const dossier = useRef(null);
  const [etat, setEtat] = useState(null); // { fait, total, cree, maj, rattache, erreur, fini }

  async function importer(liste) {
    const gpx = [...liste].filter((f) => f.name.toLowerCase().endsWith(".gpx"));
    if (!gpx.length) { setEtat({ erreur: "Aucun fichier .gpx dans la sélection." }); return; }
    const bilan = { fait: 0, total: gpx.length, cree: 0, maj: 0, rattache: 0 };
    setEtat({ ...bilan });
    let lot = [], taille = 0;
    const envoyer = async () => {
      if (!lot.length) return;
      const r = await importerTraces(lot);
      bilan.cree += r.cree; bilan.maj += r.maj; bilan.rattache += r.rattache;
      lot = []; taille = 0;
    };
    try {
      for (const f of gpx) {
        const t = lireGpx(await f.text());
        if (t) { lot.push(t); taille += t.points.length; }
        bilan.fait += 1;
        if (lot.length >= 25 || taille > 60000) await envoyer();
        setEtat({ ...bilan });
      }
      await envoyer();
      setEtat({ ...bilan, fini: true });
      invaliderCarnet(qc);
    } catch (e) {
      setEtat({ ...bilan, erreur: e?.response?.data?.detail?.toString?.() ?? "Envoi interrompu : relance l'import, les tracés déjà reçus ne seront pas dupliqués." });
    }
  }

  const enCours = etat && !etat.fini && !etat.erreur;
  const choisir = (ref) => (e) => { const l = e.target.files; if (l?.length) importer(l); e.target.value = ""; };

  return (
    <Bloc icone="🗺️" couleur="#34C75933" titre="Tracés GPS" sousTitre="Fichiers GPX de l'export Apple Santé">
      <div className="space-y-3">
        <p>Sur l'iPhone : app <strong>Santé</strong> → ta photo → <em>Exporter toutes les données de santé</em>. Dans le zip,
          le dossier <code>apple_health_export/workout-routes</code> contient un GPX par entraînement en extérieur.</p>
        <p className="text-[13px] text-label-2">Chaque tracé est rattaché à la séance du carnet qui commence au même moment
          (à 5 min près) et s'affiche sur une carte quand tu l'ouvres. Les fichiers sont allégés dans le navigateur avant
          l'envoi. Réimporter le dossier ne crée pas de doublons ; un tracé sans séance sera rattaché plus tard, quand la séance arrivera.</p>
        <input ref={dossier} type="file" webkitdirectory="" className="hidden" onChange={choisir(dossier)} />
        <input ref={fichiers} type="file" multiple accept=".gpx,application/gpx+xml" className="hidden" onChange={choisir(fichiers)} />
        <div className="grid grid-cols-2 gap-2">
          <button className="btn-primaire" disabled={enCours} onClick={() => dossier.current?.click()}>Choisir le dossier</button>
          <button className="btn-teinte" disabled={enCours} onClick={() => fichiers.current?.click()}>Choisir des fichiers</button>
        </div>
        {etat?.total > 0 && (
          <div className="space-y-1">
            <div className="h-1.5 rounded-full bg-remplissage overflow-hidden">
              <div className="h-full bg-ios-green transition-all" style={{ width: `${(100 * etat.fait) / etat.total}%` }} />
            </div>
            <p className="text-[13px] text-label-2 chiffres">
              {etat.fini ? "✓ " : ""}{etat.fait} / {pluriel(etat.total, "fichier")} · {pluriel(etat.cree, "nouveau tracé", "nouveaux tracés")},
              {" "}{etat.maj} mis à jour · {pluriel(etat.rattache, "rattaché")} à une séance
            </p>
          </div>
        )}
        {etat?.erreur && <p className="text-[13px] text-ios-red">{etat.erreur}</p>}
      </div>
    </Bloc>
  );
}

// ── Intervals.icu (séances de la montre avec tracé GPS) ─────────────────────
// L'app gratuite « Intervals.icu Companion » y envoie chaque entraînement de l'Apple Watch ;
// le carnet les récupère avec la clé API personnelle (gratuite).
const dateHeure = (iso) => new Date(iso).toLocaleString("fr-FR", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function BlocIntervals() {
  const qc = useQueryClient();
  const { data: statut, isError, refetch, isFetching } = useQuery({ queryKey: ["intervals"], queryFn: getIntervals });
  const [cle, setCle] = useState("");
  const [athlete, setAthlete] = useState("");
  const [res, setRes] = useState(null);
  const [confirmDeco, setConfirmDeco] = useState(false);
  const erreur = (e) => setRes({ erreur: e?.response?.data?.detail?.toString?.() ?? "Intervals.icu ne répond pas, réessaie plus tard." });

  const synchro = useMutation({
    mutationFn: () => synchroIntervals(true),
    onSuccess: (r) => { setRes(r); qc.setQueryData(["intervals"], r); invaliderCarnet(qc); },
    onError: erreur,
  });
  const historique = useMutation({
    mutationFn: historiqueIntervals,
    onSuccess: () => invaliderCarnet(qc),
  });
  const connexion = useMutation({
    mutationFn: () => connecterIntervals(cle.trim(), athlete.trim() || null),
    onSuccess: (r) => {
      qc.setQueryData(["intervals"], r); setCle(""); setAthlete(""); setRes(null);
      synchro.mutate(undefined, { onSettled: () => setVenantDeConnecter(true) });
    },
    onError: erreur,
  });
  const deco = useMutation({
    mutationFn: deconnecterIntervals,
    onSuccess: (r) => { qc.setQueryData(["intervals"], r); setRes(null); },
  });
  const { user } = useAuth();
  const [changerMontre, setChangerMontre] = useState(false);
  const [venantDeConnecter, setVenantDeConnecter] = useState(false);
  const montre = useMutation({
    mutationFn: choisirMontre,
    onSuccess: (r) => { qc.setQueryData(["intervals"], r); setChangerMontre(false); },
  });

  return (
    <Bloc id="intervals" icone="⌚" couleur="#5E5CE626" titre="Intervals.icu" sousTitre="Séances de la montre avec tracé GPS et dénivelé">
      {!statut ? (
        // Statut pas encore reçu (réveil du serveur) : ne pas afficher le formulaire comme si rien n'était connecté
        isError ? (
          <div className="flex items-center gap-3">
            <p className="flex-1 text-[13px] text-ios-red">Impossible de lire l'état de la connexion.</p>
            <button className={btnP} disabled={isFetching} onClick={() => refetch()}>{isFetching ? "…" : "Réessayer"}</button>
          </div>
        ) : <p className="text-[13px] text-label-2">Vérification de la connexion…</p>
      ) : statut.connecte ? (
        <div className="space-y-3">
          <p>✓ Connecté{statut.athlete_id ? <> (athlète <code>{statut.athlete_id}</code>)</> : null}.
            {statut.derniere_synchro && <span className="text-label-2"> Dernière synchro : {dateHeure(statut.derniere_synchro)}.</span>}</p>
          <p className="text-[13px] text-label-2">L'app Intervals.icu Companion envoie chaque entraînement de la montre
            sur Intervals.icu ; le carnet va ensuite les chercher via l'API d'Intervals.icu à chaque ouverture (au plus une fois
            par quart d'heure) et chaque matin si la synchro du matin est activée. Chaque séance est fusionnée avec celle du carnet qui commence au même moment, sans toucher à
            son titre, et son tracé apparaît sur la carte.</p>
          <div className="flex items-center gap-3">
            <button className={btnP} disabled={synchro.isPending} onClick={() => synchro.mutate()}>
              {synchro.isPending ? "Synchro en cours…" : "Synchroniser maintenant"}
            </button>
            <button className={lienDanger} onClick={() => setConfirmDeco(true)}>Déconnecter</button>
          </div>
          <div className="tuile p-3.5 space-y-2">
            <p className="text-[15px] font-semibold">Historique de forme</p>
            <p className="text-[13px] text-label-2">La synchro relit les 60 derniers jours. Pour les analyses sur le long terme,
              récupère une fois tout l'historique d'Intervals.icu (pas, sommeil, VFC, FC au repos, SpO2…) : seuls les jours
              absents du carnet sont ajoutés, rien n'est remplacé.</p>
            <button className={btnP} disabled={historique.isPending} onClick={() => historique.mutate()}>
              {historique.isPending ? "Récupération… (jusqu'à une minute)" : "Récupérer tout l'historique"}
            </button>
            {historique.data && (
              <p className="text-[13px] text-label-2 chiffres">
                ✓ {pluriel(historique.data.mesures, "mesure ajoutée", "mesures ajoutées")}
                {historique.data.du ? ` · données depuis le ${new Date(historique.data.du).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })}` : ""}
                {historique.data.par_type?.pas ? ` · ${historique.data.par_type.pas} jours de pas` : ""}.
              </p>
            )}
            {historique.isError && (
              <p className="text-[13px] text-ios-red">{historique.error?.response?.data?.detail?.toString?.() ?? "Intervals.icu ne répond pas, réessaie plus tard."}</p>
            )}
          </div>
          <Diagnostic auto={venantDeConnecter} synchroEnCours={synchro.isPending}
            onSynchro={() => synchro.mutateAsync()} />
          {user?.est_admin ? <SynchroNocturne /> : (
            <p className="text-[13px] text-label-2">Synchro du matin : automatique, rien à configurer.</p>
          )}
          <details className="tuile p-3.5" open={changerMontre || undefined}>
            <summary className="text-[15px] font-semibold cursor-pointer">
              Guide d'installation{statut.montre ? ` · ${nomMontre(statut.montre)}` : ""}
            </summary>
            <div className="pt-3 space-y-4">
              {(changerMontre || !statut.montre) ? (
                <ChoixMontre valeur={statut.montre} enCours={montre.isPending} onChoix={(m) => montre.mutate(m)} />
              ) : (
                <button className="text-[13px] text-brand active:opacity-50" onClick={() => setChangerMontre(true)}>Changer de montre</button>
              )}
              <GuideIntervals montre={statut.montre} />
            </div>
          </details>
        </div>
      ) : (
        <div className="space-y-3">
          {(!statut.montre || changerMontre) ? (
            <ChoixMontre valeur={statut.montre} enCours={montre.isPending} onChoix={(m) => montre.mutate(m)} />
          ) : (
            <>
              <div className="flex items-center gap-2">
                <p className="flex-1 text-[15px]">Montre : <strong>{nomMontre(statut.montre)}</strong></p>
                <button className="text-[13px] text-brand active:opacity-50" onClick={() => setChangerMontre(true)}>Changer</button>
              </div>
              <GuideIntervals montre={statut.montre} />
            </>
          )}
          {statut.montre && !changerMontre && (
          <Option titre="Clé API et identifiant">
            <p className="text-[13px] text-label-2">La clé reste sur le serveur du carnet et ne sert qu'à lire tes séances.</p>
            <input className="champ" type="password" autoComplete="off" placeholder="Clé API" value={cle} onChange={(e) => setCle(e.target.value)} />
            <input className="champ" autoComplete="off" placeholder="Identifiant d'athlète (ex. i123456)" value={athlete} onChange={(e) => setAthlete(e.target.value)} />
            <button className={btnP} disabled={cle.trim().length < 10 || connexion.isPending} onClick={() => connexion.mutate()}>
              {connexion.isPending ? "Vérification…" : "Connecter"}
            </button>
          </Option>
          )}
        </div>
      )}
      {res && !res.erreur && !res.ignore && (
        <p className="text-[13px] text-label-2 chiffres">✓ {pluriel(res.nouvelles, "nouvelle séance", "nouvelles séances")}, {pluriel(res.completees, "complétée")},
          {" "}{pluriel(res.traces, "tracé ajouté", "tracés ajoutés")}.</p>
      )}
      {res?.forme_recue && !res.erreur && (
        <p className="text-[13px] text-label-2 chiffres">
          Mesures de forme fournies par Intervals.icu sur les {res.forme_jours} derniers jours :
          {" "}FC au repos {res.forme_recue.fc_repos} j · VFC {res.forme_recue.vfc} j · VO2max {res.forme_recue.vo2max} j
          {" "}· sommeil {res.forme_recue.sommeil} j · phases {res.forme_recue.sommeil_profond ?? 0} j
          {" "}· éveil {res.forme_recue.sommeil_eveil ?? 0} j.
          {res.forme_recue.champs_sommeil && Object.keys(res.forme_recue.champs_sommeil).length > 0 && (
            <span className="block mt-0.5">
              Champs de sommeil remplis dans Intervals :{" "}
              {Object.entries(res.forme_recue.champs_sommeil).map(([k, n]) => `${k} (${n} j)`).join(", ")}.
            </span>
          )}
        </p>
      )}
      {synchro.isPending && !statut?.derniere_synchro && (
        <p className="text-[13px] text-label-2">Première synchro : récupération des 60 derniers jours, cela peut prendre une minute.</p>
      )}
      {res?.erreur && <p className="text-[13px] text-ios-red">{res.erreur}</p>}
      <ConfirmDialog open={confirmDeco} title="Déconnecter Intervals.icu ?" danger confirmLabel="Déconnecter"
        message="Les séances et tracés déjà récupérés restent dans le carnet."
        onConfirm={() => { setConfirmDeco(false); deco.mutate(); }} onCancel={() => setConfirmDeco(false)} />
    </Bloc>
  );
}

// Synchro chaque nuit via GitHub Actions (.github/workflows/synchro-nocturne.yml).
// Le token de synchro (import_token côté serveur) prouve au carnet que l'appel vient de toi.
function SynchroNocturne() {
  const [token, setToken] = useState(null);
  const [ouvert, setOuvert] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [copie, copier] = useCopie();

  async function ouvrir() {
    if (!token) setToken((await getImportToken()).import_token);
    setOuvert((o) => !o);
  }

  return (
    <div className="tuile p-3.5 text-[13px] space-y-2">
      <p className="text-[15px] font-semibold">Synchro du matin</p>
      <p className="text-label-2">Une tâche GitHub gratuite réveille le carnet chaque matin pour récupérer séances et
        mesures de forme, même si tu n'ouvres pas l'app, puis envoie la notification à l'heure choisie dans Profil.</p>
      <button className="btn-teinte w-full" onClick={ouvrir}>{ouvert ? "Masquer" : "Configurer"}</button>
      {ouvert && token && (
        <div className="space-y-2 text-label-2">
          <div>
            <p className="libelle">Ton token de synchro (à garder secret)</p>
            <div className="flex gap-2 items-start">
              <Code>{token}</Code>
              <button className={btn} onClick={() => copier(token, "tok")}>{copie === "tok" ? "✓" : "Copier"}</button>
            </div>
            <button className={`${lienDanger} mt-1.5 px-1`} onClick={() => setConfirmRegen(true)}>Régénérer le token</button>
          </div>
          <ol className="list-decimal pl-5 space-y-1">
            <li>Sur github.com, dépôt du carnet : <em>Settings</em> → <em>Secrets and variables</em> → <em>Actions</em>
              → <em>New repository secret</em>.</li>
            <li>Nom : <code>CARNET_IMPORT_TOKEN</code> · Valeur : le token ci-dessus.</li>
            <li>Pour tester : onglet <em>Actions</em> → « Synchro du matin Intervals.icu » → <em>Run workflow</em>.</li>
          </ol>
        </div>
      )}
      <ConfirmDialog open={confirmRegen} title="Régénérer le token ?" danger
        message="L'ancien token ne fonctionnera plus : il faudra mettre à jour le secret GitHub."
        onConfirm={async () => { setToken((await regenererImportToken()).import_token); setConfirmRegen(false); }}
        onCancel={() => setConfirmRegen(false)} />
    </div>
  );
}

// ── Analyse avec n'importe quelle IA ──────────────────────────────────────
function BlocAnalyseIA() {
  const qc = useQueryClient();
  const [copie, copier] = useCopie();
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [chargement, setChargement] = useState(null);
  const { data } = useQuery({ queryKey: ["analyse-token"], queryFn: getAnalyseToken });
  const lien = data ? `${urlApiAbsolue()}/analyse/${data.analyse_token}` : "";

  async function copierTout() {
    setChargement("copie");
    try {
      const md = await exporterCarnet("md");
      await copier(`${promptAnalyse("(contenu ci-dessous)")}\n\n---\n\n${md}`, "tout");
    } finally { setChargement(null); }
  }

  async function exporter(format) {
    setChargement(format);
    try {
      const contenu = await exporterCarnet(format);
      const date = new Date().toISOString().slice(0, 10);
      if (format === "json") telecharger(JSON.stringify(contenu, null, 2), `carnet-${date}.json`, "application/json");
      else if (format === "csv") telecharger(contenu, `carnet-${date}.csv`, "text/csv");
      else telecharger(contenu, `carnet-${date}.md`, "text/markdown");
    } finally { setChargement(null); }
  }

  return (
    <>
      <Bloc id="ia" icone="✳️" couleur="#FF950026" titre="Analyse avec ton IA" sousTitre="ChatGPT, Gemini, Claude, Le Chat, Copilot…">
        <div className="space-y-3">
          <p className="text-[13px] text-label-2">
            Utilise l'IA de ton choix, même en version gratuite (aucune clé ni abonnement) : donne-lui accès à <strong>tout</strong> ton
            carnet de l'une de ces façons, puis colle le tout dans une conversation.
          </p>
          <div className="flex flex-wrap gap-2">
            {IAS.map((ia) => <a key={ia.id} href={ia.url} target="_blank" rel="noreferrer" className={btn}>{ia.nom} ↗</a>)}
          </div>

          <Option titre="Copier tout le contenu (recommandé)">
            <p className="text-[13px] text-label-2">
              Marche avec toutes les IA : copie la consigne d'analyse et l'export complet, puis colle-les dans la conversation.
            </p>
            <button className={btnP} disabled={chargement === "copie"} onClick={copierTout}>
              {copie === "tout" ? "✓ Copié" : chargement === "copie" ? "…" : "Copier consigne + carnet"}
            </button>
          </Option>

          <Option titre="Lien secret en lecture seule">
            <p className="text-[13px] text-label-2">
              Pour les IA qui savent ouvrir une page web (ChatGPT, Claude…) : elles lisent la version à jour du carnet à chaque fois.
              Ajoute <code>?format=json</code> ou <code>?format=csv</code> pour d'autres formats.
            </p>
            <div className="flex gap-2 items-start">
              <Code>{lien || "…"}</Code>
              <button className={btn} disabled={!lien} onClick={() => copier(lien, "lien")}>{copie === "lien" ? "✓" : "Copier"}</button>
            </div>
            <div className="flex flex-wrap gap-2">
              <button className={btn} disabled={!lien} onClick={() => copier(promptAnalyse(lien), "prompt")}>
                {copie === "prompt" ? "✓ Copié" : "Copier lien + consigne d'analyse"}
              </button>
            </div>
            <button className={lienDanger} onClick={() => setConfirmRegen(true)}>
              Régénérer le lien (invalide l'ancien)
            </button>
          </Option>

          <Option titre="Fichier à joindre">
            <p className="text-[13px] text-label-2">Télécharge un fichier et joins-le à la conversation (ou à un Projet / GPT personnalisé / Gem pour l'avoir en contexte permanent).</p>
            <div className="flex flex-wrap gap-2">
              {[["md", "Markdown"], ["csv", "CSV (tableur)"], ["json", "JSON"]].map(([f, l]) => (
                <button key={f} className={btn} disabled={chargement === f} onClick={() => exporter(f)}>
                  {chargement === f ? "…" : l}
                </button>
              ))}
            </div>
          </Option>
        </div>
      </Bloc>
      <ConfirmDialog open={confirmRegen} title="Régénérer le lien d'analyse ?" danger
        message="L'ancien lien ne fonctionnera plus (utile si tu l'as partagé par erreur)."
        onConfirm={async () => { await regenererAnalyseToken(); qc.invalidateQueries({ queryKey: ["analyse-token"] }); setConfirmRegen(false); }}
        onCancel={() => setConfirmRegen(false)} />
    </>
  );
}

// ── Plan avec n'importe quelle IA ──────────────────────────────────────────
function BlocPlanIA() {
  return (
    <Bloc id="plan" icone="🗓️" couleur="#007AFF26" titre="Plan avec ton IA" sousTitre="Tes séances prévues, préparées par l'IA de ton choix">
      <p className="text-[13px] text-label-2">
        Dans l'onglet <strong>Plan</strong>, {appuie} <strong>Plan IA</strong> : copie la consigne et ton carnet, colle-les dans
        ChatGPT, Gemini, Claude ou une autre IA, puis recolle sa réponse. Les séances s'ajoutent à la semaine choisie
        et, une fois réalisées, ton activité prend leur nom.
      </p>
      <p className="text-[13px] text-label-2">
        Pour que ton IA s'en charge chaque semaine, l'assistant écrit une consigne sur mesure à partir de ton objectif,
        de tes disponibilités et de tes contraintes.
      </p>
      <div className="flex flex-wrap gap-2">
        <Link to="/mon-ia" className={btnP}>Mon IA crée mon plan</Link>
        <Link to="/plan" className={btn}>Ouvrir le Plan</Link>
      </div>
    </Bloc>
  );
}

// ── Plan avec Claude Code (envoi automatique, option avancée) ──────────────────────────────────────────────────
function BlocPlanClaude() {
  const qc = useQueryClient();
  const [copie, copier] = useCopie();
  const [visible, setVisible] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const { data } = useQuery({ queryKey: ["claude-token"], queryFn: getClaudeToken });
  const token = data?.claude_token ?? "";
  const ligneEnv = `CARNET_TOKEN=${token}`;

  return (
    <>
      <Bloc id="claude-code" icone="⚙️" couleur="#8E8E9326" titre="Envoi automatique (avancé)" sousTitre="Pour Claude Code ou un script : le plan arrive sans copier-coller">
        <div className="space-y-3">
          <p className="text-[13px] text-label-2">
            Claude Code lit ton carnet et t'envoie tes séances prévues (onglet <strong>Plan</strong>) avec ce token,
            via le script <code>outils/carnet.py</code>. Ajoute la ligne ci-dessous dans le fichier <code>.env</code> du projet.
          </p>
          <div className="flex gap-2 items-start">
            <Code>{token ? (visible ? ligneEnv : "CARNET_TOKEN=••••••••••••••••") : "…"}</Code>
            <button className={btn} disabled={!token} onClick={() => setVisible(!visible)}>{visible ? "Masquer" : "Afficher"}</button>
            <button className={btn} disabled={!token} onClick={() => copier(ligneEnv, "env")}>{copie === "env" ? "✓" : "Copier"}</button>
          </div>
          <p className="text-[13px] text-label-2">
            Ce token permet de lire tout le carnet et d'ajouter, modifier ou retirer des séances prévues (jamais les séances réalisées ni celles ajoutées à la main) : ne le partage pas.
          </p>
          <button className={lienDanger} onClick={() => setConfirmRegen(true)}>
            Régénérer le token (invalide l'ancien)
          </button>
        </div>
      </Bloc>
      <ConfirmDialog open={confirmRegen} title="Régénérer le token Claude ?" danger
        message="L'ancien token ne fonctionnera plus : il faudra redonner la consigne à Claude (assistant « Mon IA crée mon plan ») ou mettre à jour le fichier .env."
        onConfirm={async () => { await regenererClaudeToken(); qc.invalidateQueries({ queryKey: ["claude-token"] }); setConfirmRegen(false); }}
        onCancel={() => setConfirmRegen(false)} />
    </>
  );
}

export default function Sources() {
  useEffect(() => {
    const ancre = window.location.hash.slice(1);
    const cible = { claude: "ia", intervals: "intervals" }[ancre] ?? ancre;
    if (["ia", "plan", "claude-code", "intervals"].includes(cible)) {
      setTimeout(() => document.getElementById(cible)?.scrollIntoView({ behavior: "smooth" }), 300);
    }
  }, []);

  return (
    <Page titre="Sources" sousTitre="Import et export">
      <div className="space-y-1.5">
        <h2 className="entete-liste">Importer</h2>
        <div className="space-y-3">
          {/* Import GPX masqué : les tracés arrivent par Intervals.icu (BlocTraces). Le CSV reste pour l'historique (export Strava) */}
          <BlocIntervals />
          <BlocNuitsImportees />
          <BlocFichier />
        </div>
      </div>
      <div className="space-y-1.5">
        <h2 className="entete-liste">Intelligence artificielle</h2>
        <div className="space-y-3">
          <BlocAnalyseIA />
          <BlocPlanIA />
          <BlocPlanClaude />
        </div>
      </div>
    </Page>
  );
}

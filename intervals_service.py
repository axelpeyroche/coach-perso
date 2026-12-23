"""
Synchro Intervals.icu : les séances de l'Apple Watch y arrivent toutes seules (app gratuite
« Intervals.icu Companion ») ; on les récupère avec leur tracé GPS, l'altitude et la FC
grâce à la clé API personnelle de l'utilisateur (gratuite).

Chaque séance est fusionnée avec celle du carnet qui commence au même moment (ou créée),
puis son tracé est enregistré et rattaché comme un GPX de l'export Santé. Le flux de FC sert
à calculer les zones et la dérive cardiaque, les autres flux donnent la puissance, la foulée,
l'oscillation verticale, le temps de contact et les pas ; le suivi « wellness » apporte le sommeil,
la FC au repos, la VFC et la VO2max (sans écraser les valeurs déjà présentes).
"""
from __future__ import annotations

import base64
import json
import logging
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

from sqlalchemy import func
from sqlalchemy.orm import Session

import analyses_service as an
import carnet_service as cs
import decoupage as dc
import rpe_service
import wellness_champs as wc
from models import Activite, MesureSante, PhasesNuit, TraceGPS, Utilisateur

_log = logging.getLogger(__name__)

API = "https://intervals.icu/api/v1"
FENETRE_JOURS = 14          # séances relues à chaque synchro (l'iPhone peut envoyer en retard)
PREMIERE_FENETRE_JOURS = 60
INTERVALLE_MIN = timedelta(minutes=15)  # pas plus d'une synchro automatique par quart d'heure
PAS_TRACE_M = 10            # comme les GPX importés : un point tous les 10 m
VERSION_ANALYSE = 4         # FC soutenue 20/60 min (FC au seuil), zones de FC, dérive cardiaque, durabilité, puissance, foulée, oscillation, contact, ratio vertical, pas


class IntervalsErreur(Exception):
    """Erreur affichable telle quelle à l'utilisateur."""


class IntervalsIntrouvable(IntervalsErreur):
    """404 : athlète (lecture) ou séance prévue (écriture) absente d'Intervals.icu."""


def _appel(cle: str, chemin: str, params: Optional[dict] = None, methode: str = "GET",
           corps=None, introuvable: Optional[str] = None):
    url = API + chemin + ("?" + urllib.parse.urlencode(params) if params else "")
    auth = base64.b64encode(f"API_KEY:{cle}".encode()).decode()
    entetes = {"Authorization": f"Basic {auth}", "Accept": "application/json", "User-Agent": "coach-perso"}
    data = None
    if corps is not None:
        data = json.dumps(corps, ensure_ascii=False).encode("utf-8")
        entetes["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=methode, headers=entetes)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            brut = r.read()
            return json.loads(brut.decode("utf-8")) if brut.strip() else None
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise IntervalsErreur("Clé API Intervals.icu refusée : vérifie-la dans Intervals.icu → Settings → Developer Settings") from e
        if e.code == 404:
            raise IntervalsIntrouvable(introuvable or "Athlète introuvable sur Intervals.icu : vérifie l'identifiant (ex. i123456)") from e
        if e.code in (400, 422):
            raise IntervalsErreur("Intervals.icu a refusé la séance : vérifie son contenu (durées, allures)") from e
        if e.code == 429:
            raise IntervalsErreur("Intervals.icu reçoit trop de demandes : réessaie dans une minute") from e
        raise IntervalsErreur(f"Intervals.icu a répondu {e.code}") from e
    except (urllib.error.URLError, TimeoutError) as e:
        raise IntervalsErreur("Intervals.icu ne répond pas, réessaie plus tard") from e


# ── Séances prévues envoyées sur la montre (calendrier Intervals.icu → Garmin, Coros, Suunto, Apple…) ──

def envoyer_seance(user: Utilisateur, corps: dict, event_id: Optional[str] = None) -> str:
    """Crée la séance dans le calendrier Intervals.icu (ou la met à jour) ; renvoie son identifiant."""
    athlete = urllib.parse.quote(user.intervals_athlete_id or "0")
    if event_id:
        try:
            r = _appel(user.intervals_cle, f"/athlete/{athlete}/events/{urllib.parse.quote(str(event_id))}",
                       methode="PUT", corps=corps, introuvable="Séance introuvable sur Intervals.icu")
            return str((r or {}).get("id") or event_id)
        except IntervalsIntrouvable:
            pass  # supprimée côté Intervals.icu : on la recrée
    else:
        # Envoi précédent peut-être créé sans réponse reçue (délai dépassé) : on le retrouve
        # par son external_id plutôt que d'en créer un second sur la montre.
        deja = _retrouver(user, athlete, corps)
        if deja:
            return envoyer_seance(user, corps, deja)
    r = _appel(user.intervals_cle, f"/athlete/{athlete}/events", methode="POST", corps=corps)
    if not isinstance(r, dict) or not r.get("id"):
        raise IntervalsErreur("Intervals.icu n'a pas confirmé la séance, réessaie")
    return str(r["id"])


def _retrouver(user: Utilisateur, athlete: str, corps: dict) -> Optional[str]:
    """Identifiant d'un événement déjà présent avec le même external_id (± 3 semaines), au mieux."""
    ext = corps.get("external_id")
    try:
        jour = date.fromisoformat(str(corps.get("start_date_local", ""))[:10])
    except ValueError:
        return None
    if not ext:
        return None
    try:
        evts = _appel(user.intervals_cle, f"/athlete/{athlete}/events",
                      params={"oldest": (jour - timedelta(days=21)).isoformat(),
                              "newest": (jour + timedelta(days=21)).isoformat()})
    except IntervalsErreur:
        return None
    for e in evts if isinstance(evts, list) else []:
        if isinstance(e, dict) and e.get("external_id") == ext and e.get("id"):
            return str(e["id"])
    return None


def retirer_seance(user: Utilisateur, event_id: str) -> None:
    """Supprime la séance du calendrier Intervals.icu (déjà absente : rien à faire)."""
    athlete = urllib.parse.quote(user.intervals_athlete_id or "0")
    try:
        _appel(user.intervals_cle, f"/athlete/{athlete}/events/{urllib.parse.quote(str(event_id))}",
               methode="DELETE", introuvable="Séance introuvable sur Intervals.icu")
    except IntervalsIntrouvable:
        pass


def verifier(cle: str, athlete_id: Optional[str]) -> dict:
    """Vérifie la clé ; retourne {id, nom} de l'athlète (« 0 » = celui de la clé)."""
    a = _appel(cle, f"/athlete/{urllib.parse.quote(athlete_id or '0')}")
    return {"id": str(a.get("id") or athlete_id or "0"), "nom": a.get("name") or a.get("firstname")}


def _heure_locale(iso: Optional[str], tz: ZoneInfo) -> Optional[datetime]:
    if not iso:
        return None
    d = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    return d.astimezone(tz).replace(tzinfo=None) if d.tzinfo else d


def _points(streams: list, debut_seance: datetime) -> tuple[Optional[datetime], list[list]]:
    """Flux Intervals (latlng : data = latitudes, data2 = longitudes ; altitude ; time en s)
    → (heure du premier point, [[lat, lon, altitude|null, secondes depuis le premier point|null], …]).
    Sans heure reçue pour un point, elle reste vide : jamais une heure inventée."""
    par_type = {s.get("type"): s for s in streams or []}
    ll = par_type.get("latlng") or {}
    lats, lons = ll.get("data") or [], ll.get("data2") or []
    alts = (par_type.get("altitude") or {}).get("data") or []
    temps = (par_type.get("time") or {}).get("data") or []
    bruts = []
    for i, (la, lo) in enumerate(zip(lats, lons)):
        if la is None or lo is None or not (-90 <= la <= 90 and -180 <= lo <= 180) or (la == 0 and lo == 0):
            continue
        t = temps[i] if i < len(temps) else None
        alt = alts[i] if i < len(alts) else None
        bruts.append([la, lo, alt, t])
    if len(bruts) < 2:
        return None, []
    t0 = next((p[3] for p in bruts if p[3] is not None), 0)
    garde = [bruts[0]]
    for i, p in enumerate(bruts[1:], 1):
        if i == len(bruts) - 1 or cs._distance_m(garde[-1], p) >= PAS_TRACE_M:
            garde.append(p)
    pts = [[round(la, 6), round(lo, 6), None if alt is None else round(alt, 1),
            None if t is None else int(round(t - t0))]
           for la, lo, alt, t in garde]
    return debut_seance + timedelta(seconds=t0), pts


def _donnees(a: dict, tz: ZoneInfo) -> Optional[dict]:
    debut = _heure_locale(a.get("start_date"), tz) or _heure_locale(a.get("start_date_local"), tz)
    if not debut:
        return None
    duree = a.get("elapsed_time") or a.get("moving_time")
    dist = a.get("distance") or a.get("icu_distance")
    d = {
        "sport": cs.normaliser_sport(a.get("type")),
        "debut": debut,
        "duree_sec": int(duree) if duree else None,
        "distance_km": round(dist / 1000, 3) if dist else None,
        "dplus_m": int(round(a["total_elevation_gain"])) if a.get("total_elevation_gain") is not None else None,
        "fc_moyenne_bpm": a.get("average_heartrate") or None,
        "fc_max_bpm": a.get("max_heartrate") or None,
        "calories": a.get("calories") or None,
        "details": {"intervals_id": str(a["id"])},
    }
    if duree:
        d["details"]["fin"] = (debut + timedelta(seconds=int(duree))).isoformat(timespec="seconds")
    return d


def analyse_fc(streams: list, user: Utilisateur, sport: str, duree_sec: Optional[int]) -> dict:
    """Zones de FC (Karvonen) et dérive cardiaque tirées des flux heartrate / time / distance."""
    par_type = {s.get("type"): (s.get("data") or []) for s in streams or []}
    fc, temps, dist = par_type.get("heartrate") or [], par_type.get("time") or [], par_type.get("distance") or []
    res: dict = {}
    pts = [(temps[i], v) for i, v in enumerate(fc) if v and i < len(temps) and temps[i] is not None and 30 <= v <= 240]
    if len(pts) >= 10:
        poids = [max(1.0, min(30.0, pts[i + 1][0] - t)) if i + 1 < len(pts) else 1.0 for i, (t, _) in enumerate(pts)]
        res["zones_fc"] = cs._zones_fc(pts, poids, user.fc_max, user.fc_repos, cs.bornes_utilisateur(user))
        if sport in cs.SPORTS_PIED:
            res["fc_soutenue"] = cs.fc_soutenue(pts)
    if sport in cs.SPORTS_PIED and dist and (duree_sec or 0) >= an.DERIVE_MIN_MIN * 60:
        res["derive_fc"] = an.derive_cardiaque(temps, fc, dist)
    if sport in cs.SPORTS_PIED and dist and (duree_sec or 0) >= an.DURABILITE_MIN_MIN * 60:
        res["durabilite_pct"] = an.durabilite(temps, fc, dist)
    return res


PAS_COURBE_FC = 30          # secondes par point de la courbe de FC gardée pour les séances de force


def courbe_fc(streams: list, debut_utc: Optional[str]) -> dict:
    """FC moyenne par tranche de 30 s depuis le départ de la montre : {debut (UTC), pas, v: [bpm | None]}.

    Gardée pour les séances de force seulement : elle sert à lire la FC bloc par bloc (AMRAP, EMOM…)
    quand le RPE est estimé. Sans FC exploitable, v est vide (et la question n'est pas reposée)."""
    par_type = {s.get("type"): (s.get("data") or []) for s in streams or []}
    fc, temps = par_type.get("heartrate") or [], par_type.get("time") or []
    pts = [(float(temps[i]), float(v)) for i, v in enumerate(fc)
           if isinstance(v, (int, float)) and i < len(temps) and isinstance(temps[i], (int, float)) and 30 <= v <= 240]
    res = {"debut": debut_utc, "pas": PAS_COURBE_FC, "v": []}
    if len(pts) < 10 or pts[-1][0] <= 0 or pts[-1][0] > 12 * 3600:
        return res
    n = int(pts[-1][0] // PAS_COURBE_FC) + 1
    somme, poids = [0.0] * n, [0.0] * n
    for i, (t, v) in enumerate(pts):
        # Une mesure vaut jusqu'à la suivante (30 s au plus), répartie sur les tranches qu'elle couvre
        fin = min(pts[i + 1][0], t + 30.0) if i + 1 < len(pts) else t + 1.0
        while t < fin:
            k = int(t // PAS_COURBE_FC)
            if not 0 <= k < n:
                break
            borne = min(fin, (k + 1) * PAS_COURBE_FC)
            somme[k] += v * (borne - t)
            poids[k] += borne - t
            t = borne
    res["v"] = [round(s / p) if p >= PAS_COURBE_FC / 3 else None for s, p in zip(somme, poids)]
    return res


def resume_flux(streams: list, sport: str) -> dict:
    """Moyennes de la séance tirées de ses flux, (mêmes clés que l'ancien raccourci iOS) :
    puissance moyenne / max, foulée, oscillation verticale, temps de contact, pas, FC min."""
    par_type = {s.get("type"): (s.get("data") or []) for s in streams or []}
    temps = par_type.get("time") or []
    n = len(temps)
    if n < 10:
        return {}
    dt = []
    for i in range(n):
        a, b = temps[i], temps[i + 1] if i + 1 < n else None
        dt.append(max(0.0, min(30.0, b - a)) if isinstance(a, (int, float)) and isinstance(b, (int, float)) else 1.0)
    res: dict = {}
    for s in streams or []:
        data = s.get("data") or []
        if len(data) != n:
            continue
        serie = _serie(s.get("type") or "", s.get("name"), data, sport)
        if not serie:
            continue
        cle = serie["cle"]
        # Les zéros sont des arrêts (sauf en puissance, où l'on peut rouler sans pédaler)
        pts = [(v, p) for v, p in zip(serie["brut"], dt)
               if isinstance(v, (int, float)) and (v > 0 or (cle == "puissance" and v == 0))]
        total = sum(p for _, p in pts)
        if not pts or not total:
            continue
        moy = sum(v * p for v, p in pts) / total
        if cle == "puissance":
            res["puissance_moy_w"] = round(moy, 2)
            res["puissance_max_w"] = round(max(v for v, _ in pts), 2)
        elif cle in ("foulee", "oscillation", "contact"):
            res[{"foulee": "foulee_m", "oscillation": "oscillation_cm", "contact": "contact_sol_ms"}[cle]] = round(moy, 2)
        elif cle == "ratio_vertical" and 2 <= moy <= 20:
            res["ratio_vertical_pct"] = round(moy, 2)
        elif cle == "cadence" and sport in cs.SPORTS_PIED:
            res["pas"] = round(sum(v * p for v, p in pts) / 60)
        elif cle == "fc":
            fc = [v for v, _ in pts if 30 <= v <= 240]
            if fc:
                res["fc_min_bpm"] = round(min(fc))
    return res


def synchroniser_wellness(db: Session, user: Utilisateur, depuis, jusqu_a, completer: bool = False) -> tuple[int, dict]:
    """Sommeil de chaque nuit (durée, phases et score : Companion, Garmin, Suunto, COROS…, FC moyenne, SpO2, respiration),
    pas de la journée ; FC repos, VFC (SDNN) et VO2max seulement pour les jours sans valeur
    (celles déjà présentes, dont l'ancien raccourci iOS, restent la référence).
    completer=True : n'ajoute que les jours absents du carnet, sans modifier aucune valeur existante.
    Retourne (mesures enregistrées, {type: nombre de jours fournis par Intervals.icu})."""
    athlete = user.intervals_athlete_id or "0"
    lignes = _appel(user.intervals_cle, f"/athlete/{urllib.parse.quote(athlete)}/wellness",
                    {"oldest": depuis.isoformat(), "newest": jusqu_a.isoformat()}) or []
    deja = {(m.type, m.jour) for m in db.query(MesureSante).filter(
        MesureSante.utilisateur_id == user.id, MesureSante.jour >= depuis, MesureSante.type.in_(("fc_repos", "vfc", "vo2max")))}
    items = []
    masse_grasse: list[tuple] = []
    recus = {"fc_repos": 0, "vfc": 0, "vo2max": 0, "sommeil": 0, "fc_sommeil": 0, "score_sommeil": 0, "spo2": 0}
    vus_sommeil: dict[str, int] = {}
    chronos: dict = {}
    for w in lignes if isinstance(lignes, list) else []:
        try:
            jour = datetime.fromisoformat(str(w.get("id"))[:10]).date()
        except ValueError:
            continue
        if isinstance(w.get("bodyFat"), (int, float)) and 3 <= w["bodyFat"] <= 60:
            masse_grasse.append((jour, float(w["bodyFat"])))
        if w.get("sleepSecs"):
            recus["sommeil"] += 1
            items.append(("sommeil", jour, w["sleepSecs"] / 3600))
        # Phases et temps éveillé : champs personnalisés dont le code dépend de la source
        # (Companion : DeepSleep… ; Suunto : DeepSleepDuration… ; voir wellness_champs)
        champs = wc.normaliser(w)
        # Diagnostic : champs de sommeil remplis tels qu'Intervals les nomme (ex. un code de champ perso inattendu)
        for k, v in w.items():
            if v not in (None, 0, "") and ("sleep" in k.lower() or "awake" in k.lower() or "bedtime" in k.lower()):
                vus_sommeil[k] = vus_sommeil.get(k, 0) + 1
        segments = wc.chronologie(champs)
        if segments:
            chronos[jour] = segments
        for t, h in wc.phases_en_heures(champs).items():
            recus[t] = recus.get(t, 0) + 1
            items.append((t, jour, h))
        for cle, t in (("avgSleepingHR", "fc_sommeil"), ("sleepScore", "score_sommeil"),
                       ("spO2", "spo2"), ("respiration", "respiration"), ("steps", "pas")):
            if w.get(cle):
                recus[t] = recus.get(t, 0) + 1
                items.append((t, jour, float(w[cle])))
        # Nouveautés de Companion : VFC rMSSD (champ natif « hrv »), récupération FC, temps au lit,
        # asymétrie de marche (en %) ; coucher et lever en heure locale « 2026-10-25T22:16:51 »
        for cle, t, div in (("hrv", "vfc_rmssd", 1), ("hrrecoveryonemin", "recup_fc", 1),
                            ("timeinbedsecs", "temps_au_lit", 3600), ("walkingasymmetry", "asymetrie_marche", 1)):
            if isinstance(champs.get(cle), (int, float)) and champs[cle] > 0:
                recus[t] = recus.get(t, 0) + 1
                items.append((t, jour, champs[cle] / div))
        for t in ("coucher", "lever"):
            v = wc.valeur(champs, t)
            try:
                h = datetime.fromisoformat(str(v).replace("Z", "+00:00")) if isinstance(v, str) else None
            except ValueError:
                h = None
            if h is None:
                continue
            if h.tzinfo:  # heure UTC (ex. Suunto) → heure locale
                h = h.astimezone(ZoneInfo(user.fuseau_horaire or "Europe/Paris"))
            heure = h.hour + h.minute / 60 + h.second / 3600
            if t == "coucher" and h.date() >= jour:  # endormi après minuit
                heure += 24
            recus[t] = recus.get(t, 0) + 1
            items.append((t, jour, heure))
        for cle, t in (("restingHR", "fc_repos"), ("hrvSDNN", "vfc"), ("vo2max", "vo2max")):
            if w.get(cle):
                recus[t] += 1
                if (t, jour) not in deja:
                    items.append((t, jour, float(w[cle])))
    recus["champs_sommeil"] = vus_sommeil
    if chronos:   # chronologie des phases (Companion « SleepStages ») : la dernière lecture fait foi
        recus["chronologie"] = len(chronos)
        existants = {p.jour: p for p in db.query(PhasesNuit).filter(
            PhasesNuit.utilisateur_id == user.id, PhasesNuit.jour.in_(list(chronos)))}
        for jour, segments in chronos.items():
            texte = json.dumps(segments, separators=(",", ":"))
            if jour in existants:
                if not completer:
                    existants[jour].segments = texte
            else:
                db.add(PhasesNuit(utilisateur_id=user.id, jour=jour, segments=texte))
        db.commit()
    if masse_grasse:   # balance connectée à Intervals : une saisie manuelle du même jour garde la priorité
        import corps_service
        for jour, v in masse_grasse:
            corps_service.enregistrer_mensurations(db, user.id, jour, {"masse_grasse": v}, source="intervals")
    if completer:
        presents = {(m.type, m.jour) for m in db.query(MesureSante.type, MesureSante.jour).filter(
            MesureSante.utilisateur_id == user.id, MesureSante.jour >= depuis, MesureSante.jour <= jusqu_a)}
        items = [it for it in items if (cs.normaliser_mesure(it[0]), it[1]) not in presents]
    if not items:
        return 0, recus
    b = cs.importer_mesures(db, user.id, items)
    return b["cree"] + b["maj"], recus


def importer_historique_wellness(db: Session, user: Utilisateur, annees_max: int = 15) -> dict:
    """Remonte l'historique wellness (pas, sommeil, VFC, FC repos, SpO2…) au-delà de la fenêtre de synchro,
    année par année, jusqu'à deux années vides. N'ajoute que les jours manquants.
    Retourne {mesures, du, par_type}."""
    tz = ZoneInfo(user.fuseau_horaire or "Europe/Paris")
    fin = (datetime.now(tz) - timedelta(days=PREMIERE_FENETRE_JOURS - 5)).date()
    total, par_type, plus_ancien, vides = 0, {}, None, 0
    for _ in range(annees_max):
        debut = fin - timedelta(days=365)
        n, recus = synchroniser_wellness(db, user, debut, fin, completer=True)
        recus.pop("champs_sommeil", None)
        db.flush()
        total += n
        fournis = sum(recus.values())
        for t, k in recus.items():
            par_type[t] = par_type.get(t, 0) + k
        if fournis:
            plus_ancien, vides = debut, 0
        else:
            vides += 1
            if vides >= 2:
                break
        fin = debut - timedelta(days=1)
    if plus_ancien:
        premier = db.query(func.min(MesureSante.jour)).filter(MesureSante.utilisateur_id == user.id).scalar()
        plus_ancien = premier or plus_ancien
    return {"mesures": total, "du": plus_ancien.isoformat() if plus_ancien else None,
            "par_type": {t: k for t, k in par_type.items() if k}}


def synchroniser(db: Session, user: Utilisateur, force: bool = False) -> dict:
    """Récupère les séances récentes d'Intervals.icu, leurs tracés, l'analyse de leur FC
    et le sommeil. Idempotent.
    Retourne un bilan {ignore, nouvelles, completees, traces, analyses, mesures}
    (ignore=True si synchro trop récente)."""
    if not user.intervals_cle:
        raise IntervalsErreur("Intervals.icu n'est pas connecté")
    maintenant = datetime.utcnow()
    if not force and user.intervals_derniere_synchro and maintenant - user.intervals_derniere_synchro < INTERVALLE_MIN:
        return {"ignore": True, "nouvelles": 0, "completees": 0, "traces": 0, "analyses": 0, "mesures": 0}
    tz = ZoneInfo(user.fuseau_horaire or "Europe/Paris")
    deja_analyse = db.query(Activite.id).filter(
        Activite.utilisateur_id == user.id,
        Activite.details.like(f'%"analyse_iv": {VERSION_ANALYSE}%')).first()
    # 1re synchro, ou nouvelle version de l'analyse des flux : on remonte plus loin
    jours = FENETRE_JOURS if user.intervals_derniere_synchro and deja_analyse else PREMIERE_FENETRE_JOURS
    depuis = (datetime.now(tz) - timedelta(days=jours)).date()
    athlete = user.intervals_athlete_id or "0"
    liste = _appel(user.intervals_cle, f"/athlete/{urllib.parse.quote(athlete)}/activities",
                   {"oldest": depuis.isoformat()}) or []

    # Séances déjà reçues d'Intervals (repérées par leur id, même fusionnées avec une séance Santé)
    connues: dict[str, Activite] = {}
    for act in (db.query(Activite).filter(Activite.utilisateur_id == user.id,
                                          Activite.debut >= datetime.combine(depuis, datetime.min.time()) - timedelta(days=2))):
        iid = cs._details_dict(act).get("intervals_id")
        if iid:
            connues[str(iid)] = act
    ignorees = [datetime.fromisoformat(x) for x in cs._ignorees(user)]
    avec_trace = {i for (i,) in db.query(TraceGPS.activite_id)
                  .filter(TraceGPS.utilisateur_id == user.id, TraceGPS.activite_id.isnot(None))}

    bilan = {"ignore": False, "nouvelles": 0, "completees": 0, "traces": 0, "analyses": 0, "mesures": 0}
    for a in sorted(liste, key=lambda x: x.get("start_date") or ""):
        if not a.get("id") or a.get("deleted"):
            continue
        iid = str(a["id"])
        act = connues.get(iid)
        if act is None:
            donnees = _donnees(a, tz)
            if donnees is None or any(abs((donnees["debut"] - d).total_seconds()) <= 120 for d in ignorees):
                continue  # séance supprimée du carnet : on ne la recrée pas
            fin = donnees["details"].pop("fin", None)
            act, statut = cs.importer_activite(db, user.id, "intervals", donnees, id_externe=iid)
            cs.fusionner_details(act, {"intervals_id": iid, **({"fin": fin} if fin else {})})
            connues[iid] = act
            bilan["nouvelles" if statut == "cree" else "completees"] += 1
        if cs._details_dict(act).get("montre_hs"):
            continue  # séance refaite depuis un GPX (montre en panne) : les flux d'Intervals sont incomplets
        # Temps en mouvement (pauses enlevées), calculé par la montre : durée et allure « à la Strava »
        mv, tot = a.get("moving_time"), a.get("elapsed_time")
        if mv and tot and 0 < mv < tot and cs._details_dict(act).get("duree_mouvement_sec") != int(mv):
            cs.fusionner_details(act, {"duree_mouvement_sec": int(mv)}, ecraser=True)
        dispo = a.get("stream_types")
        besoin_trace = act.id not in avec_trace and "latlng" in (dispo or ["latlng"]) and not a.get("trainer")
        besoin_fc = (cs._details_dict(act).get("analyse_iv") != VERSION_ANALYSE
                     and "heartrate" in (dispo or ["heartrate"]))
        # Séances de force : la courbe de FC est gardée, pour estimer l'effort bloc par bloc (rpe_service)
        besoin_courbe = (act.sport in rpe_service.SPORTS_FORCE and "fc_courbe" not in cs._details_dict(act)
                         and "heartrate" in (dispo or ["heartrate"]))
        if not besoin_trace and not besoin_fc and not besoin_courbe:
            continue
        # Analyse : tous les flux (FC, puissance, foulée…) ; sinon juste ce qu'il faut
        types = ["latlng", "altitude"] * besoin_trace + ["heartrate"] * besoin_courbe + ["time"]
        params = None if besoin_fc else {"types": ",".join(types)}
        streams = _appel(user.intervals_cle, f"/activity/{urllib.parse.quote(iid)}/streams.json", params)
        if besoin_courbe:
            cs.fusionner_details(act, {"fc_courbe": courbe_fc(streams, a.get("start_date"))})
        if besoin_fc:
            analyse = analyse_fc(streams, user, act.sport, act.duree_sec)
            # Les valeurs déjà présentes (ancien raccourci, export Santé, saisie) restent
            cs.fusionner_details(act, {"zones_fc": analyse.get("zones_fc"), **resume_flux(streams, act.sport)})
            cs.fusionner_details(act, {"derive_fc": analyse.get("derive_fc"), "durabilite_pct": analyse.get("durabilite_pct"),
                                       "fc_soutenue": analyse.get("fc_soutenue"),
                                       "analyse_iv": VERSION_ANALYSE}, ecraser=True)
            bilan["analyses"] += 1
        if not besoin_trace:
            continue
        debut_trace, pts = _points(streams, _heure_locale(a.get("start_date"), tz) or act.debut)
        if len(pts) < 2 or len(pts) > 20_000:
            continue
        t, _ = cs.enregistrer_trace(db, user.id, debut_trace, pts)
        db.flush()
        if t.activite_id is None:
            t.activite_id = act.id  # rattachement direct : on sait à quelle séance il appartient
            if not act.distance_km and t.distance_km:
                act.distance_km = t.distance_km
            if t.dplus_m is not None and not cs._details_dict(act).get("dplus_manuel"):
                act.dplus_m = t.dplus_m  # D+ du tracé, plus juste que celui d'Intervals
            cs.fusionner_details(act, {"trace": True})
        avec_trace.add(act.id)
        bilan["traces"] += 1
    try:
        bilan["mesures"], bilan["forme_recue"] = synchroniser_wellness(db, user, depuis, datetime.now(tz).date())
        bilan["forme_jours"] = (datetime.now(tz).date() - depuis).days + 1
        # Rattrapage : ce qui arrive en retard sur Intervals.icu (nuits renvoyées après coup par la montre),
        # entre la fenêtre courante et les 60 jours. Une fois par jour ou à la demande ; n'ajoute que ce qui manque.
        premiere_du_jour = not user.intervals_derniere_synchro or user.intervals_derniere_synchro.date() < maintenant.date()
        if jours < PREMIERE_FENETRE_JOURS and (force or premiere_du_jour):
            ancien = (datetime.now(tz) - timedelta(days=PREMIERE_FENETRE_JOURS)).date()
            ajoutees, tard = synchroniser_wellness(db, user, ancien, depuis - timedelta(days=1), completer=True)
            bilan["mesures"] += ajoutees
            bilan["rattrapage"] = {"mesures": ajoutees, "chronologies": tard.get("chronologie", 0)}
    except IntervalsErreur:
        _log.warning("Suivi wellness Intervals.icu indisponible", exc_info=True)
    bilan["dplus_corriges"] = cs.aligner_dplus_traces(db, user.id)
    try:
        with db.begin_nested():
            cs.rapprocher_plan(db, user.id)  # la séance guidée reliée donne l'effort de la muscu
            bilan["rpe_estimes"] = rpe_service.completer(db, user)
    except Exception:  # une estimation ratée ne doit jamais faire échouer la synchro
        _log.warning("Estimation des RPE impossible", exc_info=True)
    user.intervals_derniere_synchro = maintenant
    db.flush()
    return bilan


def completer_fc_soutenue(db: Session, user: Utilisateur, depuis, limite: int = 400) -> dict:
    """Reprise ponctuelle de l'historique : ajoute seulement « fc_soutenue » (meilleures FC moyennes
    sur 20 et 60 min) aux séances de course et de trail qui ne l'ont pas encore.
    Les séances sont rapprochées par leur id Intervals ou par leur heure de début (± 2 min).
    Rien d'autre n'est modifié. Commit à la fin."""
    tz = ZoneInfo(user.fuseau_horaire or "Europe/Paris")
    athlete = user.intervals_athlete_id or "0"
    liste = _appel(user.intervals_cle, f"/athlete/{urllib.parse.quote(athlete)}/activities",
                   {"oldest": depuis.isoformat()}) or []
    acts = [a for a in db.query(Activite).filter(
        Activite.utilisateur_id == user.id, Activite.sport.in_(cs.SPORTS_PIED),
        Activite.debut >= datetime.combine(depuis, datetime.min.time()) - timedelta(days=1))
        if not cs._details_dict(a).get("fc_soutenue")]
    par_id = {str(cs._details_dict(a).get("intervals_id")): a for a in acts if cs._details_dict(a).get("intervals_id")}
    bilan = {"intervals": len(liste), "a_completer": len(acts), "completees": 0, "sans_fc": 0, "non_rapprochees": 0}
    faits = set()
    for a in liste:
        if bilan["completees"] + bilan["sans_fc"] >= limite:
            break
        if not a.get("id") or a.get("deleted") or "heartrate" not in (a.get("stream_types") or ["heartrate"]):
            continue
        act = par_id.get(str(a["id"]))
        if act is None:
            debut = _heure_locale(a.get("start_date"), tz)
            proches = [x for x in acts if debut and abs((x.debut - debut).total_seconds()) <= 120]
            act = proches[0] if proches else None
        if act is None or act.id in faits:
            bilan["non_rapprochees"] += act is None
            continue
        faits.add(act.id)
        streams = _appel(user.intervals_cle, f"/activity/{urllib.parse.quote(str(a['id']))}/streams.json",
                         {"types": "heartrate,time"})
        par_type = {x.get("type"): (x.get("data") or []) for x in streams or []}
        fc, temps = par_type.get("heartrate") or [], par_type.get("time") or []
        fs = cs.fc_soutenue([(temps[i], v) for i, v in enumerate(fc) if v and i < len(temps) and temps[i] is not None])
        if fs:
            cs.fusionner_details(act, {"fc_soutenue": fs})
            bilan["completees"] += 1
        else:
            bilan["sans_fc"] += 1
    db.commit()
    return bilan


# ---------------------------------------------------------------------------
# Flux détaillés d'une séance (graphiques du carnet) — lecture seule, rien n'est stocké
# ---------------------------------------------------------------------------

POINTS_GRAPHIQUE = 600
_CACHE_BRUT: dict = {}      # (utilisateur, activité) → (séance, tours, source) : la matière des analyses fines
_CACHE_FLUX: dict = {}      # (utilisateur, activité) → (instant, réponse) : évite de relire Intervals à chaque ouverture
_CACHE_DUREE = timedelta(minutes=30)

# type de flux (minuscules, sans « _ ») → (clé, libellé, unité, couleur)
_FLUX_CONNUS = {
    "heartrate": ("fc", "Fréquence cardiaque", "bpm", "#FF375F"),
    "velocitysmooth": ("vitesse", "Vitesse", "km/h", "#0A84FF"),
    "cadence": ("cadence", "Cadence", "pas/min", "#BF5AF2"),
    "fixedaltitude": ("altitude", "Altitude", "m", "#30B0C7"),
    "altitude": ("altitude", "Altitude", "m", "#30B0C7"),
    "watts": ("puissance", "Puissance", "W", "#FF9F0A"),
    "verticaloscillation": ("oscillation", "Oscillation verticale", "cm", "#34C759"),
    "groundcontacttime": ("contact", "Temps de contact au sol", "ms", "#AC8E68"),
    "stancetime": ("contact", "Temps de contact au sol", "ms", "#AC8E68"),
    "stridelength": ("foulee", "Longueur de foulée", "m", "#5E5CE6"),
    "steplength": ("foulee", "Longueur de foulée", "m", "#5E5CE6"),
    "verticalratio": ("ratio_vertical", "Ratio vertical", "%", "#64D2FF"),
    "gradesmooth": ("pente", "Pente", "%", "#8E8E93"),
    "temp": ("temperature", "Température", "°C", "#FF6482"),
    "respiration": ("respiration", "Respiration", "resp/min", "#66D4CF"),
}
_FLUX_IGNORES = {"time", "distance", "latlng", "moving", "fixedheartrate", "lefttorightbalance"}


def _mediane(v: list) -> float:
    s = sorted(v)
    return s[len(s) // 2] if s else 0


def _reduire(valeurs: list, tranches: list[tuple[int, int]], dec: int = 1) -> list:
    """Moyenne de chaque tranche [i, j[ (les trous restent vides)."""
    sortie = []
    for i, j in tranches:
        bloc = [x for x in valeurs[i:j] if isinstance(x, (int, float))]
        sortie.append(round(sum(bloc) / len(bloc), dec) if bloc else None)
    return sortie


def _tranches(n: int, total: Optional[int] = None) -> list[tuple[int, int]]:
    pas = max(1, -(-(total or n) // POINTS_GRAPHIQUE))
    return [(i, min(n, i + pas)) for i in range(0, n, pas)]


def _serie(type_: str, nom: Optional[str], data: list, sport: str) -> Optional[dict]:
    norme = type_.lower().replace("_", "")
    if norme in _FLUX_IGNORES:
        return None
    nums = [x for x in data if isinstance(x, (int, float)) and not isinstance(x, bool)]
    if len(nums) < 10 or max(nums) == min(nums):
        return None
    cle, libelle, unite, couleur = _FLUX_CONNUS.get(norme, (type_, nom or type_, "", "#8E8E93"))
    facteur, med = 1.0, _mediane([x for x in nums if x])
    if cle == "vitesse":
        facteur = 3.6
    elif cle == "cadence":
        if sport in cs.SPORTS_PIED:
            facteur = 2.0 if med < 120 else 1.0     # cadence d'une seule jambe → pas/min
        else:
            unite = "tr/min"
    elif cle == "oscillation" and med > 30:
        facteur = 0.1                               # mm → cm
    elif cle == "foulee":
        facteur = 0.001 if med > 100 else 0.01 if med > 4 else 1.0
    elif cle == "ratio_vertical" and med < 1:
        facteur = 100.0
    return {"cle": cle, "nom": libelle, "unite": unite, "couleur": couleur,
            "brut": [x * facteur if isinstance(x, (int, float)) else None for x in data]}


def _num(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def _pauses(temps: list, vitesse: Optional[list]) -> tuple[set[int], list[int]]:
    """Pauses d'une séance : (indices à l'arrêt — moins de 3,6 km/h pendant 5 s ou plus —,
    indices qui suivent un saut du chrono, c.-à-d. une pause de la montre)."""
    arret, serie = set(), []
    for i, v in enumerate(vitesse or []):
        if _num(v) and v < 1.0:
            serie.append(i)
            continue
        if len(serie) >= 5:
            arret.update(serie)
        serie = []
    if len(serie) >= 5:
        arret.update(serie)
    sauts = [i for i in range(1, len(temps)) if _num(temps[i]) and _num(temps[i - 1]) and temps[i] - temps[i - 1] > 2]
    return arret, sauts


def _combler(brut: list, temps: list, arret: set[int] = frozenset(), sauts: list[int] = ()) -> list:
    """Interpole entre deux mesures successives : la montre n'enregistre foulée, oscillation et
    contact au sol que toutes les ~5 s (puissance ~3 s), et plus du tout pendant une récupération
    marchée. Les pauses (arrêt, chrono en pause) restent vides."""
    idx = [i for i, v in enumerate(brut) if _num(v) and i not in arret]
    if len(idx) < 2:
        return brut
    coupe = set(sauts)
    sortie = [None if i in arret else v for i, v in enumerate(brut)]
    for a, b in zip(idx, idx[1:]):
        ta, tb = temps[a], temps[b]
        if b - a < 2 or not _num(ta) or not _num(tb) or tb <= ta:
            continue
        if any(i in arret or i in coupe for i in range(a + 1, b + 1)):
            continue  # une pause entre les deux mesures
        for i in range(a + 1, b):
            ti = temps[i] if _num(temps[i]) else ta
            sortie[i] = brut[a] + (brut[b] - brut[a]) * (ti - ta) / (tb - ta)
    # Avant la première / après la dernière mesure : on prolonge la plus proche, sans traverser de pause
    for i in range(idx[0] - 1, -1, -1):
        if i in arret or i + 1 in coupe:
            break
        sortie[i] = brut[idx[0]]
    for i in range(idx[-1] + 1, len(brut)):
        if i in arret or i in coupe:
            break
        sortie[i] = brut[idx[-1]]
    return sortie


def _sortie(source: str, temps: list, dist_km: Optional[list], series: list, sauts: list[int] = ()) -> dict:
    """Réduit à ~POINTS_GRAPHIQUE points. À chaque saut du chrono, un point vide coupe les courbes."""
    n = len(temps)
    bornes = [0, *[i for i in sauts if 0 < i < n], n]
    tr: list = []
    for k, (a, b) in enumerate(zip(bornes, bornes[1:])):
        if k:
            tr.append(None)  # coupure
        tr += [(i + a, j + a) for i, j in _tranches(b - a, n)]

    def reduire(valeurs, dec, vide_en_coupure=True):
        out = []
        for x, t in enumerate(tr):
            if t is None:
                out.append(None if vide_en_coupure else out[-1])
            else:
                out.extend(_reduire(valeurs, [t], dec))
        return out

    return {
        "source": source,
        "temps": reduire(temps, 0, False),
        "distance": reduire(dist_km, 3, False) if dist_km else None,
        "series": [{**{k: v for k, v in s.items() if k != "brut"}, "data": reduire(s["brut"], 2)}
                   for s in series],
    }


def _vitesse_ajustee(seance, series: list) -> None:
    """Ajoute la courbe de vitesse ajustée à la pente (course et trail), superposée à la vitesse."""
    vit = next((s for s in series if s["cle"] == "vitesse"), None)
    if not vit:
        return
    ms = [v / 3.6 if _num(v) else None for v in vit["brut"]]
    va = seance.vitesse_ajustee(ms)
    if va:
        series.append({"cle": "vitesse_ajustee", "nom": "Vitesse ajustée à la pente", "unite": "km/h",
                       "couleur": vit["couleur"], "superpose": "vitesse",
                       "brut": [v * 3.6 if _num(v) else None for v in va]})


def _repetitions(seance) -> Optional[dict]:
    """Répétitions détectées dans une séance à pied (détail par répétition, FC comprise)."""
    if seance.sport not in cs.SPORTS_PIED:
        return None
    import seance_service as ss
    try:
        return ss.detecter_intervalles(seance)
    except Exception:  # ne jamais priver la fiche de ses courbes pour une détection ratée
        logging.getLogger(__name__).exception("Détection des répétitions")
        return None


def _depuis_streams(streams: list, sport: str, intervalles: Optional[list] = None) -> Optional[dict]:
    par_type = {s.get("type"): s for s in streams or [] if s.get("type")}
    temps = (par_type.get("time") or {}).get("data") or []
    n = len(temps)
    if n < 10:
        return None
    dist = (par_type.get("distance") or {}).get("data") or []
    vitesse = (par_type.get("velocity_smooth") or {}).get("data")
    arret, sauts = _pauses(temps, vitesse if vitesse and len(vitesse) == n else None)
    series, vues = [], set()
    for s in streams:
        data = s.get("data") or []
        if len(data) != n:
            continue
        serie = _serie(s.get("type") or "", s.get("name"), data, sport)
        if serie and serie["cle"] not in vues:
            vues.add(serie["cle"])
            series.append({**serie, "brut": _combler(serie["brut"], temps, arret, sauts)})
    if not series:
        return None
    dist_km = [d / 1000 if isinstance(d, (int, float)) else None for d in dist] if len(dist) == n else None
    decoupe, reps, brut = {}, None, None
    if dist_km:
        par_cle = {s["cle"]: s["brut"] for s in series}
        alt = next((d for d in ((par_type.get(t) or {}).get("data") for t in ("fixed_altitude", "altitude"))
                    if d and len(d) == n), None)
        seance = dc.Seance(temps, dist, alt, par_cle.get("fc"), par_cle.get("cadence"), sport)
        decoupe = dc.decouper(seance, intervalles)
        _vitesse_ajustee(seance, series)
        reps = _repetitions(seance)
        brut = (seance, intervalles)
    return {**_sortie("intervals", temps, dist_km, series, sauts), "decoupage": decoupe, "intervalles": reps,
            "_brut": brut}


def _depuis_trace(points: list, sport: str = "") -> Optional[dict]:
    """Repli sans Intervals : vitesse et altitude recalculées depuis le tracé GPS (un point tous les 10 m).
    Les points sans heure sont ignorés : sans temps, ni vitesse ni découpage ne peuvent se calculer."""
    points = [p for p in points if len(p) > 3 and p[3] is not None]
    if len(points) < 10:
        return None
    temps, dist, alt = [], [], []
    cumul = 0.0
    for i, p in enumerate(points):
        if i:
            cumul += cs._distance_m(points[i - 1], p)
        temps.append(p[3])
        dist.append(cumul)
        alt.append(p[2])
    # Vitesse lissée sur ±15 s
    vit = []
    for i in range(len(points)):
        a = b = i
        while a > 0 and temps[i] - temps[a - 1] <= 15:
            a -= 1
        while b < len(points) - 1 and temps[b + 1] - temps[i] <= 15:
            b += 1
        dt = temps[b] - temps[a]
        vit.append((dist[b] - dist[a]) / dt * 3.6 if dt > 0 else None)
    series = []
    for cle, nom, unite, couleur, data in (("vitesse", "Vitesse", "km/h", "#0A84FF", vit),
                                          ("altitude", "Altitude", "m", "#30B0C7", alt)):
        nums = [x for x in data if isinstance(x, (int, float))]
        if len(nums) >= 10 and max(nums) != min(nums):
            series.append({"cle": cle, "nom": nom, "unite": unite, "couleur": couleur, "brut": data})
    if not series:
        return None
    seance = dc.Seance(temps, dist, alt, sport=sport)
    decoupe = dc.decouper(seance)
    _vitesse_ajustee(seance, series)
    return {**_sortie("trace", temps, [d / 1000 for d in dist], series), "decoupage": decoupe,
            "intervalles": _repetitions(seance), "_brut": (seance, None)}


def seance_brute(user: Utilisateur, act: Activite, points_trace: Optional[list]) -> Optional[tuple]:
    """(séance, tours, source) : les mesures point par point qui servent aux courbes, pour les analyses."""
    cle = (user.id, act.id)
    flux_seance(user, act, points_trace)
    if cle not in _CACHE_BRUT and _CACHE_FLUX.pop(cle, None):
        flux_seance(user, act, points_trace)
    return _CACHE_BRUT.get(cle)


def flux_seance(user: Utilisateur, act: Activite, points_trace: Optional[list]) -> dict:
    """Courbes d'une séance : tous les flux d'Intervals.icu s'ils sont disponibles
    (FC, vitesse, cadence, altitude, oscillation verticale, foulée…), sinon ceux du tracé GPS.
    Retourne {source, temps, distance, series: [{cle, nom, unite, couleur, data}], sans_heures?, avertissement?}."""
    cle_cache = (user.id, act.id)
    deja = _CACHE_FLUX.get(cle_cache)
    if deja and datetime.utcnow() - deja[0] < _CACHE_DUREE:
        return deja[1]
    det = cs._details_dict(act)
    iid = None if det.get("montre_hs") else det.get("intervals_id")  # montre en panne : le tracé GPX fait foi
    res, avertissement = None, None
    if iid and user.intervals_cle:
        try:
            streams = _appel(user.intervals_cle, f"/activity/{urllib.parse.quote(str(iid))}/streams.json")
            try:  # tours (intervalles détectés ou saisis sur Intervals.icu) : facultatifs
                ivs = _appel(user.intervals_cle, f"/activity/{urllib.parse.quote(str(iid))}/intervals")
                intervalles = ivs.get("icu_intervals") if isinstance(ivs, dict) else None
            except IntervalsErreur:
                intervalles = None
            res = _depuis_streams(streams if isinstance(streams, list) else [], act.sport, intervalles)
        except IntervalsErreur as e:
            avertissement = str(e)
    if res is None and points_trace:
        res = _depuis_trace(points_trace, act.sport)
    if res is None:
        res = {"source": None, "temps": [], "distance": None, "series": []}
        if points_trace and not any(len(p) > 3 and p[3] is not None for p in points_trace):
            res["sans_heures"] = True
    brut = res.pop("_brut", None)
    if brut:
        _CACHE_BRUT.pop(cle_cache, None)
        if len(_CACHE_BRUT) > 50:
            _CACHE_BRUT.pop(next(iter(_CACHE_BRUT)))
        _CACHE_BRUT[cle_cache] = (brut[0], brut[1], res.get("source"))
    if avertissement:
        res = {**res, "avertissement": avertissement}
    else:
        if len(_CACHE_FLUX) > 50:
            _CACHE_FLUX.pop(next(iter(_CACHE_FLUX)))
        _CACHE_FLUX[cle_cache] = (datetime.utcnow(), res)
    return res

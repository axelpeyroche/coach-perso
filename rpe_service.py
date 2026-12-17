"""RPE estimé automatiquement pour les séances que l'athlète n'a pas notées.

- Sports où la FC parle (course, trail, vélo, marche, rando…) : modèle personnel, recalculé à chaque
  passage à partir des notes de l'athlète (FC moyenne et FC max en part de la réserve cardiaque, durée).
  Les anciennes estimations de la montre servent de repère pour les séances faciles, que l'athlète
  note rarement ; sans aucune note, un modèle de départ s'applique.
- Muscu, yoga : ce que l'athlète a noté pendant la séance guidée (difficulté par exercice) passe
  d'abord ; tout ce qu'il n'a pas noté est lu dans la fréquence cardiaque, bloc par bloc quand la
  courbe de la séance est connue (un AMRAP où le cœur monte haut compte comme un bloc dur), sinon sur
  la séance entière. La FC est traduite en effort par un modèle propre aux séances de force, appris
  sur les notes de l'athlète. Sans FC ni déroulé : la médiane des séances du même genre, « peu sûre ».

Une note saisie par l'athlète n'est jamais touchée, une estimation de la montre non plus : seuls les
RPE vides (et nos propres estimations, quand le modèle a appris) sont écrits.
"""
import json
import math
import re
from datetime import datetime, timezone
from statistics import median
from typing import Callable, Optional
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

import carnet_service as cs
from models import Activite, SeancePrevue, Utilisateur

VERSION = 2
SOURCE = cs.RPE_AUTO

# Séances de force : effort par à-coups, la FC y monte moins qu'en endurance pour un même ressenti.
# Elles ont leur propre modèle de FC, et la séance guidée (difficulté par exercice) passe devant.
SPORTS_FORCE = {"muscu", "yoga"}

COLONNES = ("c", "fcr", "fmx", "pied", "du")
A_PRIORI = (-2.0, 5.0, 6.0, -0.3, 0.0)   # modèle de départ, avant toute note
LAMBDA = 1.0                              # rappel vers le modèle de départ
POIDS_MONTRE = 0.25                       # une estimation de la montre pèse un quart d'une note

# Séances de force : constante, FC moyenne et FC max (en part de la réserve cardiaque)
A_PRIORI_FORCE = (-0.5, 10.0, 4.0)
LAMBDA_FORCE = 3.0                        # peu de notes : le modèle de départ pèse plus lourd
NOTES_FORCE_MIN = 3                       # en dessous, une estimation à la FC seule reste « peu sûre »
PLAFOND_FC_FORCE = 9.0                    # 10 (effort maximal) ne se lit pas dans la FC : à l'athlète de le dire

NOTES_DIFFICULTE = {"facile": 4.0, "correct": 6.0, "dur": 8.0, "echec": 9.0}
_GENRES = ("amrap", "emom", "test")


def _borne(x: float, bas: float, haut: float) -> float:
    return max(bas, min(haut, x))


def _fc_reference(db: Session, user: Utilisateur) -> tuple[float, float]:
    """FC max et FC de repos du Profil ; à défaut, la plus haute FC max vue dans le carnet et 60."""
    fc_max = user.fc_max
    if not fc_max:
        vues = sorted(v for (v,) in db.query(Activite.fc_max_bpm).filter(
            Activite.utilisateur_id == user.id, Activite.fc_max_bpm.isnot(None)).all() if 120 <= v <= 225)
        fc_max = vues[int(len(vues) * 0.98)] if len(vues) >= 5 else 190
    fc_repos = user.fc_repos or 60
    if fc_max - fc_repos < 40:
        fc_repos = fc_max - 40
    return float(fc_max), float(fc_repos)


def traits(a: Activite, fc_max: float, fc_repos: float) -> Optional[list[float]]:
    """Ce que le modèle regarde d'une séance, ou None si la FC ou la durée manque."""
    if a.sport in SPORTS_FORCE or not a.fc_moyenne_bpm or not a.duree_sec or a.duree_sec < 180:
        return None
    reserve = fc_max - fc_repos
    fcr = _borne((a.fc_moyenne_bpm - fc_repos) / reserve, 0.0, 1.1)
    fmx = _borne((a.fc_max_bpm - fc_repos) / reserve, 0.0, 1.1) if a.fc_max_bpm else min(1.1, fcr + 0.1)
    return [1.0, fcr, max(fcr, fmx), 1.0 if a.sport in cs.SPORTS_PIED else 0.0,
            math.log(max(3.0, a.duree_sec / 60))]


def _resoudre(m: list[list[float]], b: list[float]) -> list[float]:
    """Système linéaire par élimination de Gauss (pivot partiel) : pas de numpy sur le serveur."""
    n = len(b)
    t = [ligne[:] + [b[i]] for i, ligne in enumerate(m)]
    for i in range(n):
        p = max(range(i, n), key=lambda r: abs(t[r][i]))
        t[i], t[p] = t[p], t[i]
        if abs(t[i][i]) < 1e-12:
            continue
        for r in range(n):
            if r != i:
                f = t[r][i] / t[i][i]
                t[r] = [x - f * y for x, y in zip(t[r], t[i])]
    return [t[i][n] / t[i][i] if abs(t[i][i]) >= 1e-12 else 0.0 for i in range(n)]


def ajuster(exemples: list[tuple[list[float], float, float]], a_priori=A_PRIORI, rappel: float = LAMBDA) -> list[float]:
    """Régression ridge pondérée, rappelée vers le modèle de départ : exemples = (traits, rpe, poids)."""
    n = len(a_priori)
    m = [[rappel if i == j else 0.0 for j in range(n)] for i in range(n)]
    b = [0.0] * n
    for x, y, w in exemples:
        ecart = y - sum(p * v for p, v in zip(a_priori, x))
        for i in range(n):
            b[i] += w * x[i] * ecart
            for j in range(n):
                m[i][j] += w * x[i] * x[j]
    return [p + d for p, d in zip(a_priori, _resoudre(m, b))]


def traits_force(fc_moy: Optional[float], fc_pic: Optional[float], fc_max: float, fc_repos: float) -> Optional[list[float]]:
    """Traits d'une séance de force, ou d'un de ses blocs : FC moyenne et FC la plus haute, en réserve."""
    if not fc_moy:
        return None
    reserve = fc_max - fc_repos
    fcr = _borne((fc_moy - fc_repos) / reserve, 0.0, 1.1)
    fmx = _borne((fc_pic - fc_repos) / reserve, 0.0, 1.1) if fc_pic else min(1.1, fcr + 0.15)
    return [1.0, fcr, max(fcr, fmx)]


def predire(poids: list[float], x: list[float]) -> float:
    return _borne(sum(p * v for p, v in zip(poids, x)), 1.0, 10.0)


def _genre(titre: Optional[str]) -> Optional[str]:
    t = cs._sans_accents(titre or "")
    return next((g for g in _GENRES if re.search(rf"\b{g}", t)), None)


def _mediane_genre(notes: list[tuple[str, Optional[str], float]], sport: str, titre: Optional[str]) -> Optional[float]:
    """Médiane des séances notées du même genre (AMRAP, EMOM…) s'il y en a 3, sinon du même sport."""
    du_sport = [r for s, _, r in notes if s == sport]
    g = _genre(titre)
    du_genre = [r for s, t, r in notes if s == sport and g and _genre(t) == g]
    choix = du_genre if len(du_genre) >= 3 else du_sport
    return float(median(choix)) if choix else None


def _instant(iso) -> Optional[datetime]:
    try:
        return datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except ValueError:
        return None


def blocs_deroule(deroule: Optional[dict]) -> list[dict]:
    """Blocs de la séance guidée : {poids (s), note | None, debut (s depuis le départ) | None, duree (s) | None}.

    Un circuit AMRAP est un seul bloc ; ses exercices ne sont pas recomptés. Le départ de chaque bloc est
    celui noté par la séance guidée (debut_s) ; pour les déroulés plus anciens, il est reconstitué en
    mettant les durées bout à bout."""
    if not isinstance(deroule, dict):
        return []
    circuits = [b for b in deroule.get("amrap") or [] if isinstance(b, dict)]
    blocs, curseur, n_circuit, dans_circuit = [], 0.0, 0, False
    for e in deroule.get("exercices") or []:
        if not isinstance(e, dict):
            continue
        duree = e.get("duree_s") if isinstance(e.get("duree_s"), (int, float)) and e["duree_s"] > 0 else None
        debut = e.get("debut_s") if isinstance(e.get("debut_s"), (int, float)) and e["debut_s"] >= 0 else None
        if debut is None and duree is not None:
            debut = curseur
        if debut is not None and duree is not None:
            curseur = max(curseur, debut + duree)
        if e.get("amrap_min"):
            if dans_circuit:
                continue                         # même circuit : déjà compté
            dans_circuit = True
            c = circuits[n_circuit] if n_circuit < len(circuits) else {}
            n_circuit += 1
            if c.get("passe"):
                continue
            minutes = c.get("minutes") or e.get("amrap_min")
            minutes = float(minutes) if isinstance(minutes, (int, float)) and minutes > 0 else 10.0
            blocs.append({"poids": minutes * 60, "note": NOTES_DIFFICULTE.get(c.get("difficulte")),
                          "debut": debut, "duree": duree})
            continue
        dans_circuit = False
        if e.get("passe") and not e.get("series_faites"):
            continue                             # exercice sauté
        blocs.append({"poids": float(duree) if duree else 240.0, "note": NOTES_DIFFICULTE.get(e.get("difficulte")),
                      "debut": debut if duree else None, "duree": duree})
    return blocs


def depuis_deroule(deroule: Optional[dict], repli: Optional[float],
                   note_fc: Optional[Callable[[dict], Optional[float]]] = None,
                   fc_seance: Optional[float] = None) -> Optional[tuple[float, float, bool]]:
    """(effort, part de la séance appuyée sur une note ou sur la FC, FC utilisée ?) d'après la séance guidée.

    Chaque bloc pèse sa durée ; la séance ressentie tient autant de la moyenne que du bloc le plus dur.
    Un bloc sans difficulté notée est lu dans sa propre fréquence cardiaque (note_fc). Quand la courbe
    manque, il prend l'effort que dit la FC de la séance entière (fc_seance), et le résultat est ramené
    vers cet effort à proportion du temps non noté : la FC de la séance compte déjà les blocs faciles,
    les y mêler une seconde fois la ferait baisser à tort. Sans FC du tout, la médiane habituelle
    (repli). Sans aucune difficulté notée : None."""
    blocs = blocs_deroule(deroule)
    if not any(b["note"] is not None for b in blocs):
        return None
    total = sum(b["poids"] for b in blocs)
    retenus, appuye, sur_seance = [], 0.0, 0.0
    avec_fc = False
    for b in blocs:
        note = b["note"]
        if note is None and note_fc is not None:
            note = note_fc(b)
        if note is None and b["note"] is None and fc_seance is not None:
            note = fc_seance
            sur_seance += b["poids"]
        avec_fc = avec_fc or (b["note"] is None and note is not None)
        if note is not None:
            appuye += b["poids"]
        else:
            note = repli
        if note is not None:
            retenus.append((b["poids"], note))
    moyenne = sum(p * n for p, n in retenus) / sum(p for p, _ in retenus)
    effort = 0.5 * moyenne + 0.5 * max(n for _, n in retenus)
    if sur_seance:
        part = sur_seance / total
        effort = (1 - part) * effort + part * fc_seance
    return effort, appuye / total, avec_fc


def fc_du_bloc(courbe: Optional[dict], decalage_s: Optional[float], bloc: dict) -> Optional[tuple[float, float]]:
    """(FC moyenne, FC la plus haute) de la courbe pendant un bloc de la séance guidée, ou None.

    decalage_s : secondes entre le départ de la montre et celui de la séance guidée. Il faut au moins
    une minute de bloc, couverte aux deux tiers par des mesures."""
    if not isinstance(courbe, dict) or decalage_s is None or bloc.get("debut") is None or not bloc.get("duree"):
        return None
    v, pas = courbe.get("v"), courbe.get("pas")
    if not isinstance(v, list) or not v or not isinstance(pas, (int, float)) or pas <= 0:
        return None
    debut = decalage_s + bloc["debut"]
    fin = debut + bloc["duree"]
    i0, i1 = int(max(0.0, debut) // pas), int(math.ceil(min(fin, len(v) * pas) / pas))
    attendu = math.ceil(bloc["duree"] / pas)
    mesures = [x for x in v[i0:max(i0, i1)] if isinstance(x, (int, float)) and 30 <= x <= 240]
    if bloc["duree"] < 60 or len(mesures) < 2 or len(mesures) < attendu * 2 / 3:
        return None
    return sum(mesures) / len(mesures), float(max(mesures))


def _decalage_montre(deroule: Optional[dict], courbe: Optional[dict], a: Activite, tz: ZoneInfo) -> Optional[float]:
    """Secondes entre le départ de la montre (début de la courbe de FC) et celui de la séance guidée."""
    if not isinstance(deroule, dict) or not isinstance(courbe, dict) or not courbe.get("v"):
        return None
    guide = _instant(deroule.get("debut"))
    montre = _instant(courbe.get("debut")) if courbe.get("debut") else None
    if montre is None or montre.tzinfo is None:
        montre = a.debut.replace(tzinfo=tz) if a.debut else None       # heure locale du carnet
    if guide is None or montre is None:
        return None
    if guide.tzinfo is None:
        guide = guide.replace(tzinfo=timezone.utc)
    ecart = (guide - montre).total_seconds()
    return ecart if abs(ecart) <= 6 * 3600 else None


def completer(db: Session, user: Utilisateur) -> int:
    """Estime le RPE des séances non notées et met à jour nos estimations quand le modèle a appris.
    Retourne le nombre de séances écrites."""
    acts = db.query(Activite).filter(Activite.utilisateur_id == user.id).all()
    if not acts:
        return 0
    details = {a.id: cs._details_dict(a) for a in acts}
    source = {a.id: details[a.id].get("rpe_source") for a in acts}
    par_id = {a.id: a for a in acts}

    # L'effort global noté en fin de séance guidée vaut une note de l'athlète
    deroules = {}
    for p in db.query(SeancePrevue).filter(SeancePrevue.utilisateur_id == user.id,
                                           SeancePrevue.activite_id.isnot(None),
                                           SeancePrevue.deroule.isnot(None)).all():
        a = par_id.get(p.activite_id)
        if a is None:
            continue
        deroules[a.id] = cs.lire_deroule(p)
        if cs.reporter_effort(p, a):
            details[a.id] = cs._details_dict(a)
            source[a.id] = None

    fc_max, fc_repos = _fc_reference(db, user)
    exemples, notes = [], []
    for a in acts:
        if a.rpe is None or source[a.id] == SOURCE:
            continue                              # jamais d'apprentissage sur nos propres estimations
        note = source[a.id] is None
        x = traits(a, fc_max, fc_repos)
        if x:
            exemples.append((x, float(a.rpe), 1.0 if note else POIDS_MONTRE))
        if note or a.sport not in SPORTS_FORCE:
            notes.append((a.sport, a.titre, float(a.rpe)))
    poids = ajuster(exemples)

    # Séances de force : modèle de FC à part, appris sur les seules notes de l'athlète
    exemples_force = []
    for a in acts:
        if a.sport in SPORTS_FORCE and a.rpe is not None and source[a.id] is None and (a.duree_sec or 0) >= 180:
            x = traits_force(a.fc_moyenne_bpm, a.fc_max_bpm, fc_max, fc_repos)
            if x:
                exemples_force.append((x, float(a.rpe), 1.0))
    poids_force = ajuster(exemples_force, A_PRIORI_FORCE, LAMBDA_FORCE)
    tz = ZoneInfo(getattr(user, "fuseau_horaire", None) or "Europe/Paris")

    def effort_fc_seance(a) -> Optional[float]:
        """Effort que dit la FC d'une séance de force prise en entier."""
        x = traits_force(a.fc_moyenne_bpm, a.fc_max_bpm, fc_max, fc_repos) if a.sport in SPORTS_FORCE else None
        return min(PLAFOND_FC_FORCE, predire(poids_force, x)) if x else None

    def effort_guide(a, repli) -> Optional[tuple[float, float, bool]]:
        """Séance guidée : ressentis notés, et FC pour ce qui ne l'est pas (du bloc, sinon de la séance)."""
        if a.sport not in SPORTS_FORCE or a.id not in deroules:
            return None
        courbe = details[a.id].get("fc_courbe")
        ecart_montre = _decalage_montre(deroules[a.id], courbe, a, tz)

        def note_fc(bloc):
            fc = fc_du_bloc(courbe, ecart_montre, bloc)
            x = traits_force(fc[0], fc[1], fc_max, fc_repos) if fc else None
            return min(PLAFOND_FC_FORCE, predire(poids_force, x)) if x else None

        return depuis_deroule(deroules[a.id], repli, note_fc, effort_fc_seance(a))

    # Décalage personnel de la règle muscu : écart moyen entre les notes et la règle, tiré vers 0
    ecarts = []
    for a in acts:
        if a.rpe is not None and source[a.id] is None and a.id in deroules:
            r = effort_guide(a, None)
            if r:
                ecarts.append(float(a.rpe) - r[0])
    decalage = sum(ecarts) / (len(ecarts) + 2)

    n = 0
    for a in acts:
        if a.rpe is not None and source[a.id] != SOURCE:
            continue                              # noté par l'athlète ou estimé par la montre
        if not a.duree_sec or a.duree_sec < 180:
            continue
        x = traits(a, fc_max, fc_repos)
        if x:
            valeur, base, sure = predire(poids, x), "fc", True
        else:
            repli = _mediane_genre(notes, a.sport, a.titre)
            fc_seance = effort_fc_seance(a)
            r = effort_guide(a, repli)
            if r:
                valeur, sure = _borne(r[0] + decalage, 1.0, 10.0), r[1] >= 0.5
                base = "deroule_fc" if r[2] else "deroule"
            elif fc_seance is not None:
                valeur, base, sure = fc_seance, "fc", len(exemples_force) >= NOTES_FORCE_MIN
            elif repli is not None:
                valeur, base, sure = repli, "mediane", False
            else:
                continue                          # rien pour estimer : la séance reste à noter
        auto = {"v": VERSION, "base": base}
        if not sure:
            auto["confiance"] = "faible"
        valeur = float(math.floor(valeur + 0.5))
        det = details[a.id]
        if a.rpe == valeur and det.get("rpe_auto") == auto and source[a.id] == SOURCE:
            continue
        a.rpe = valeur
        det["rpe_source"], det["rpe_auto"] = SOURCE, auto
        a.details = json.dumps(det, ensure_ascii=False)
        n += 1
    if n:
        db.flush()
    return n

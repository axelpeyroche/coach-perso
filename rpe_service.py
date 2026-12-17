"""RPE estimé automatiquement pour les séances que l'athlète n'a pas notées.

- Sports où la FC parle (course, trail, vélo, marche, rando…) : modèle personnel, recalculé à chaque
  passage à partir des notes de l'athlète (FC moyenne et FC max en part de la réserve cardiaque, durée).
  Les anciennes estimations de la montre servent de repère pour les séances faciles, que l'athlète
  note rarement ; sans aucune note, un modèle de départ s'applique.
- Muscu : la FC ne dit rien de l'effort. On lit le déroulé de la séance guidée (difficulté notée par
  exercice) ; sans déroulé, la médiane des séances du même genre, signalée « peu sûre ».

Une note saisie par l'athlète n'est jamais touchée, une estimation de la montre non plus : seuls les
RPE vides (et nos propres estimations, quand le modèle a appris) sont écrits.
"""
import json
import math
import re
from statistics import median
from typing import Optional

from sqlalchemy.orm import Session

import carnet_service as cs
from models import Activite, SeancePrevue, Utilisateur

VERSION = 1
SOURCE = cs.RPE_AUTO

# Sports où la fréquence cardiaque ne reflète pas l'effort ressenti
SANS_FC = {"muscu", "yoga"}

COLONNES = ("c", "fcr", "fmx", "pied", "du")
A_PRIORI = (-2.0, 5.0, 6.0, -0.3, 0.0)   # modèle de départ, avant toute note
LAMBDA = 1.0                              # rappel vers le modèle de départ
POIDS_MONTRE = 0.25                       # une estimation de la montre pèse un quart d'une note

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
    if a.sport in SANS_FC or not a.fc_moyenne_bpm or not a.duree_sec or a.duree_sec < 180:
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


def ajuster(exemples: list[tuple[list[float], float, float]]) -> list[float]:
    """Régression ridge pondérée, rappelée vers le modèle de départ : exemples = (traits, rpe, poids)."""
    n = len(COLONNES)
    m = [[LAMBDA if i == j else 0.0 for j in range(n)] for i in range(n)]
    b = [0.0] * n
    for x, y, w in exemples:
        ecart = y - sum(p * v for p, v in zip(A_PRIORI, x))
        for i in range(n):
            b[i] += w * x[i] * ecart
            for j in range(n):
                m[i][j] += w * x[i] * x[j]
    return [p + d for p, d in zip(A_PRIORI, _resoudre(m, b))]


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


def depuis_deroule(deroule: Optional[dict], repli: Optional[float]) -> Optional[tuple[float, float]]:
    """(effort, part de la séance couverte par des difficultés notées) d'après la séance guidée.

    Chaque bloc pèse sa durée ; la séance ressentie tient autant de la moyenne que du bloc le plus dur.
    Les blocs sans difficulté notée prennent la médiane habituelle (repli) quand elle existe."""
    if not isinstance(deroule, dict):
        return None
    blocs = []                                   # (poids en secondes, note ou None)
    for b in deroule.get("amrap") or []:
        if isinstance(b, dict) and not b.get("passe"):
            blocs.append((float(b.get("minutes") or 10) * 60, NOTES_DIFFICULTE.get(b.get("difficulte"))))
    for e in deroule.get("exercices") or []:
        if not isinstance(e, dict) or e.get("amrap_min"):
            continue                             # les exercices d'un AMRAP sont comptés par leur bloc
        if e.get("passe") and not e.get("series_faites"):
            continue                             # exercice sauté
        duree = e.get("duree_s")
        blocs.append((float(duree) if isinstance(duree, (int, float)) and duree > 0 else 240.0,
                      NOTES_DIFFICULTE.get(e.get("difficulte"))))
    notes = [(p, n) for p, n in blocs if n is not None]
    if not notes:
        return None
    total = sum(p for p, _ in blocs)
    couverture = sum(p for p, _ in notes) / total
    if repli is not None:
        blocs = [(p, n if n is not None else repli) for p, n in blocs]
    else:
        blocs = notes
    moyenne = sum(p * n for p, n in blocs) / sum(p for p, _ in blocs)
    return 0.5 * moyenne + 0.5 * max(n for _, n in blocs), couverture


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
        if note or a.sport not in SANS_FC:
            notes.append((a.sport, a.titre, float(a.rpe)))
    poids = ajuster(exemples)

    # Décalage personnel de la règle muscu : écart moyen entre les notes et la règle, tiré vers 0
    ecarts = []
    for a in acts:
        if a.rpe is not None and source[a.id] is None and a.id in deroules:
            r = depuis_deroule(deroules[a.id], None)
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
            r = depuis_deroule(deroules.get(a.id), repli) if a.sport in SANS_FC else None
            if r:
                valeur, base, sure = _borne(r[0] + decalage, 1.0, 10.0), "deroule", r[1] >= 0.5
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

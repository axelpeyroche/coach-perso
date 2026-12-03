"""
Noms des champs « wellness » d'Intervals.icu selon l'origine des données.

Les champs natifs (sleepSecs, sleepScore, restingHR, hrv, steps…) sont les mêmes pour toutes les montres.
Les phases de sommeil, l'éveil et les heures de coucher/lever passent par des champs personnalisés
dont le code dépend de qui les remplit : Intervals Companion (Apple Watch), une passerelle Garmin,
les clés de l'API Suunto, ou un code choisi à la main. Les clés sont comparées en minuscules, sans « _ ».
"""
from __future__ import annotations

import json
from datetime import datetime

ALIAS = {
    "sommeil_profond": ("deepsleep", "deepsleepduration", "deepsleepsecs", "deepsleepseconds", "garmindeepsleep"),
    "sommeil_leger": ("lightsleep", "lightsleepduration", "lightsleepsecs", "lightsleepseconds", "garminlightsleep"),
    "sommeil_paradoxal": ("remsleep", "remsleepduration", "remsleepsecs", "remsleepseconds", "rem", "garminremsleep"),
    "sommeil_eveil": ("awaketime", "awake", "awakesleep", "awakesecs", "awakeduration", "awakesleepduration",
                      "wakeaftersleeponsetduration", "garminawakesleep"),
    "coucher": ("sleepstartlocal", "bedtimestart", "sleepstart", "bedtime"),
    "lever": ("sleependlocal", "bedtimeend", "sleepend", "waketime"),
}
PHASES = ("sommeil_profond", "sommeil_leger", "sommeil_paradoxal")


def normaliser(w: dict) -> dict:
    return {str(k).lower().replace("_", ""): v for k, v in w.items()}


def valeur(champs: dict, type_: str):
    """Première valeur renseignée parmi les codes possibles du type."""
    for c in ALIAS[type_]:
        v = champs.get(c)
        if v not in (None, "", 0):
            return v
    return None


def phases_en_heures(champs: dict) -> dict:
    """{type: heures} pour les phases et l'éveil. Les valeurs sont normalement en secondes ; si les trois
    phases réunies font moins de 1 440 (une nuit de moins de 24 min en secondes est impossible),
    elles sont en minutes."""
    brut = {t: valeur(champs, t) for t in (*PHASES, "sommeil_eveil")}
    brut = {t: float(v) for t, v in brut.items() if isinstance(v, (int, float)) and v > 0}
    total = sum(v for t, v in brut.items() if t in PHASES)
    div = 60 if 0 < total < 1440 else 3600
    return {t: v / div for t, v in brut.items()}


_STADES = {"core": "leger", "light": "leger", "asleep": "leger", "asleepunspecified": "leger", "deep": "profond",
           "rem": "paradoxal", "awake": "eveil", "wake": "eveil", "inbed": None}


def chronologie(champs: dict) -> list[list[str]]:
    """Segments [début, fin, phase] triés, lus dans « SleepStages » (JSON texte ou liste) :
    [{"start": "2026-12-02T22:31:05", "end": "…", "stage": "core"}, …]. Heures locales sans fuseau.
    Segments illisibles, inconnus ou de durée nulle ignorés."""
    brut = champs.get("sleepstages")
    if isinstance(brut, str):
        try:
            brut = json.loads(brut)
        except ValueError:
            return []
    out = []
    for s in brut if isinstance(brut, list) else []:
        if not isinstance(s, dict):
            continue
        phase = _STADES.get(str(s.get("stage", "")).lower().replace("_", "").replace(" ", ""))
        try:
            debut = datetime.fromisoformat(str(s.get("start"))[:19])
            fin = datetime.fromisoformat(str(s.get("end"))[:19])
        except ValueError:
            continue
        if phase and fin > debut:
            out.append([debut.isoformat(timespec="seconds"), fin.isoformat(timespec="seconds"), phase])
    return sorted(out)

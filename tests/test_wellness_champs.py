"""Champs wellness d'Intervals.icu selon la marque (phases, éveil, coucher/lever)."""
from datetime import datetime, timedelta

import diagnostic_service as diag
import wellness_champs as wc


def test_phases_companion_en_secondes():
    h = wc.phases_en_heures(wc.normaliser({"DeepSleep": 3600, "LightSleep": 14400, "REMSleep": 5400, "AwakeTime": 900}))
    assert h == {"sommeil_profond": 1, "sommeil_leger": 4, "sommeil_paradoxal": 1.5, "sommeil_eveil": 0.25}


def test_phases_suunto_et_garmin():
    suunto = wc.phases_en_heures(wc.normaliser({"DeepSleepDuration": 7200, "LightSleepDuration": 10800,
                                                "REMSleepDuration": 3600, "WakeAfterSleepOnsetDuration": 600}))
    assert suunto["sommeil_profond"] == 2 and suunto["sommeil_eveil"] == 600 / 3600
    garmin = wc.phases_en_heures(wc.normaliser({"Garmin_Deep_Sleep": 3600, "garminLightSleep": 7200}))
    assert garmin == {"sommeil_profond": 1, "sommeil_leger": 2}


def test_phases_en_minutes():
    h = wc.phases_en_heures(wc.normaliser({"DeepSleep": 90, "LightSleep": 240, "REMSleep": 120, "Awake": 15}))
    assert h["sommeil_profond"] == 1.5 and h["sommeil_eveil"] == 0.25


def test_coucher_lever_alias():
    c = wc.normaliser({"BedtimeStart": "2026-12-02T23:10:00", "BedtimeEnd": "2026-12-03T07:00:00"})
    assert wc.valeur(c, "coucher").startswith("2026-12-02") and wc.valeur(c, "lever").endswith("07:00:00")


def test_diagnostic_phases_suunto():
    maintenant = datetime(2026, 11, 12, 9, 0)
    wellness = [{"id": f"2026-11-{j:02d}", "sleepSecs": 26000, "DeepSleepDuration": 5000} for j in range(1, 12)]
    pts = {p["id"]: p for p in diag.controles("suunto", [], wellness, set(), maintenant - timedelta(hours=1), maintenant)}
    assert pts["phases"]["statut"] == "ok"
    vide = {p["id"]: p for p in diag.controles("suunto", [], [], set(), None, maintenant)}
    assert "DeepSleepDuration" in vide["phases"]["conseil"]
    coros = {p["id"]: p for p in diag.controles("coros", [], [], set(), None, maintenant)}
    assert "pas les phases" in coros["phases"]["conseil"]


def test_chronologie_companion():
    texte = ('[{"start":"2026-12-02T23:10:00","end":"2026-12-02T23:40:00","stage":"deep"},'
             '{"start":"2026-12-02T22:31:05","end":"2026-12-02T23:10:00","stage":"core"},'
             '{"start":"2026-12-03T03:00:00","end":"2026-12-03T03:05:00","stage":"awake"},'
             '{"start":"2026-12-03T04:00:00","end":"2026-12-03T04:30:00","stage":"rem"},'
             '{"start":"2026-12-03T05:00:00","end":"2026-12-03T05:00:00","stage":"core"},'
             '{"start":"x","end":"y","stage":"core"},{"start":"2026-12-03T05:00:00","end":"2026-12-03T06:00:00","stage":"inBed"}]')
    seg = wc.chronologie(wc.normaliser({"SleepStages": texte}))
    assert [s[2] for s in seg] == ["leger", "profond", "eveil", "paradoxal"]
    assert seg[0] == ["2026-12-02T22:31:05", "2026-12-02T23:10:00", "leger"]


def test_chronologie_absente_ou_illisible():
    assert wc.chronologie({}) == []
    assert wc.chronologie({"sleepstages": "pas du json"}) == []
    assert wc.chronologie({"sleepstages": [{"start": "2026-12-02T22:00:00Z", "end": "2026-12-02T23:00:00Z", "stage": "REM"}]}) \
        == [["2026-12-02T22:00:00", "2026-12-02T23:00:00", "paradoxal"]]

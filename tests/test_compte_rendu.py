"""Compte rendu de course : écarts au temps visé, moitiés, préparation, et robustesse de l'outil d'export."""
import gzip
import http.client
import io
import json
from datetime import date, datetime, timedelta

import pytest

import compte_rendu_service as cr
import decoupage as dc
from models import Activite, Objectif


def _seance(allures, sport="course"):
    """Une allure (s/km) par kilomètre, un point tous les 10 m."""
    temps, dist = [0.0], [0.0]
    for a in allures:
        for _ in range(100):
            temps.append(temps[-1] + a / 100)
            dist.append(dist[-1] + 10)
    return dc.Seance(temps, dist, [100.0] * len(temps), sport=sport)


def test_ecart_au_temps_vise_par_kilometre():
    d = cr.deroule(_seance([300] * 5 + [330] * 4), "course", 9 * 300, None)
    assert len(d["passages"]) == 9
    assert abs(d["passages"][4]["ecart_sec"]) <= 1              # à l'heure jusqu'au 5e km
    assert d["passages"][-1]["ecart_sec"] == pytest.approx(120, abs=2)   # 4 km à +30 s
    assert d["moities"][1]["allure_sec_km"] - d["moities"][0]["allure_sec_km"] == pytest.approx(27, abs=2)
    assert sum(t["ecart_sec"] for t in d["tiers"]) == pytest.approx(120, abs=3)
    assert d["tiers"][0]["ecart_sec"] == pytest.approx(0, abs=1)


def test_passages_prevus_suivent_le_tableau_d_allure():
    passages = [{"km": 5, "cumul_sec": 1800}, {"km": 10, "cumul_sec": 3000}]   # montée puis descente
    x, t = cr.courbe_prevue(3300, passages)
    assert x == [0, 0.5, 1] and t == [0, 1980, 3300]


def test_trace_incomplete_ecartee():
    s = _seance([300] * 8)
    assert cr.trace_coherente(s, 8.1, 2420)
    assert not cr.trace_coherente(s, 10, 3000)


def test_constats_neutres():
    d = cr.deroule(_seance([300] * 5 + [330] * 4), "course", 9 * 300, None)
    est = {"temps": {k: {"sec": v} for k, v in (("optimiste", 2600), ("visee", 2750), ("prudente", 2900))}}
    lignes = cr.constats(120, d, est, 2820, "cible")
    assert "dans la fourchette" in lignes[0]
    assert "Seconde moitié plus lente" in lignes[1]
    assert "km 6 et 9" in lignes[-1]


def test_compte_rendu_complet(db, user):
    jour = date(2026, 10, 4)
    o = Objectif(utilisateur_id=user.id, type="course", titre="Semi", sport="course", date_cible=jour,
                 distance_km=21.1, temps_cible_sec=6600, statut="atteint")
    db.add(o)
    for k in range(1, 60, 3):
        db.add(Activite(utilisateur_id=user.id, sport="course", titre="Footing", duree_sec=3000, distance_km=9,
                        debut=datetime.combine(jour - timedelta(days=k), datetime.min.time())))
    db.flush()
    r = cr.compte_rendu(db, user, o, jour + timedelta(days=1))
    assert not r["disponible"] and "rattache" in r["raison"]
    course = Activite(utilisateur_id=user.id, sport="course", titre="Semi", duree_sec=6859, distance_km=21.0,
                      debut=datetime(2026, 10, 4, 9))
    db.add(course)
    db.flush()
    r = cr.compte_rendu(db, user, o, jour + timedelta(days=1))
    assert r["disponible"] and r["ecart_sec"] == 259 and r["seance"]["id"] == course.id
    # La course elle-même ne compte ni dans l'estimation ni dans la préparation
    assert "21" not in (r["estimation"]["base"] or "").split("—")[-1]
    assert len(r["preparation"]["semaines"]) == cr.SEMAINES_PREPA
    assert r["preparation"]["semaines"][-1]["fin"] == "2026-10-03"
    assert r["preparation"]["plus_longue_km"] == 9
    # Temps saisi à la main : il prime, la séance reste reliée
    o.resultat_temps_sec = 6850
    r = cr.compte_rendu(db, user, o, jour + timedelta(days=1))
    assert r["ecart_sec"] == 250 and r["seance"]["id"] == course.id


# ── Outil en ligne de commande ───────────────────────────────────────────────

class _Reponse(io.BytesIO):
    def __init__(self, octets, coupee=False):
        super().__init__(octets)
        self.headers, self.coupee = {"Content-Type": "application/json", "Content-Encoding": "gzip"}, coupee

    def read(self, *a):
        if self.coupee:
            raise http.client.IncompleteRead(b"", 10)
        return super().read(*a)


def test_export_coupe_relance_mais_jamais_une_ecriture(monkeypatch):
    import importlib.util
    import pathlib
    spec = importlib.util.spec_from_file_location("carnet_cli", pathlib.Path(__file__).parents[1] / "outils" / "carnet.py")
    cli = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cli)
    monkeypatch.setattr(cli, "_config", lambda: ("http://test", "x"))
    monkeypatch.setattr(cli.time, "sleep", lambda s: None)
    appels = []
    corps = gzip.compress(json.dumps({"ok": 1}).encode())

    def ouvrir(req, timeout=0):
        appels.append(req.get_method())
        return _Reponse(corps, coupee=len(appels) < 3)
    monkeypatch.setattr(cli.urllib.request, "urlopen", ouvrir)
    assert cli._appel("GET", "/x") == {"ok": 1} and len(appels) == 3
    appels.clear()
    with pytest.raises(SystemExit):
        cli._appel("POST", "/x", corps={})
    assert appels == ["POST"]

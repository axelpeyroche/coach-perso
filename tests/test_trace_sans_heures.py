"""Tracé GPS sans heures : aucune vitesse ni découpage inventés."""
from datetime import datetime

import intervals_service as iv
from models import Activite

DEBUT = datetime(2026, 11, 26, 8)


def _trace(n=131, pas_sec=None):
    """n points espacés d'environ 20 m vers le nord ; pas_sec = secondes entre deux points (None : pas d'heures)."""
    return [[45.75 + i * 0.00018, 4.85, 200.0 + i % 7, None if pas_sec is None else i * pas_sec] for i in range(n)]


def _flux(user, points, id_):
    return iv.flux_seance(user, Activite(id=id_, utilisateur_id=user.id, sport="velo", debut=DEBUT), points)


def test_sans_heures_rien_n_est_calcule(user):
    for k, points in enumerate((_trace(), [p[:2] for p in _trace()], [p[:3] for p in _trace()])):
        flux = _flux(user, points, 990_001 + k)
        assert flux["series"] == [] and "decoupage" not in flux
        assert flux["sans_heures"] is True
        assert iv.seance_brute(user, Activite(id=990_001 + k, utilisateur_id=user.id, sport="velo", debut=DEBUT), points) is None


def test_avec_heures_vitesse_reelle(user):
    flux = _flux(user, _trace(pas_sec=4), 990_011)  # 20 m toutes les 4 s : 18 km/h
    vit = next(s for s in flux["series"] if s["cle"] == "vitesse")["data"]
    assert all(17.5 < v < 18.5 for v in vit if v is not None)
    assert flux["decoupage"] and "sans_heures" not in flux


def test_points_sans_heure_ignores():
    points = _trace(pas_sec=4)
    for i in range(5, 60, 3):
        points[i][3] = None
    vit = next(s for s in iv._depuis_trace(points, "velo")["series"] if s["cle"] == "vitesse")["data"]
    assert all(17.5 < v < 18.5 for v in vit if v is not None)


def test_synchro_n_invente_pas_d_heure():
    lat = [45.75 + i * 0.00018 for i in range(12)]
    ll = {"type": "latlng", "data": lat, "data2": [4.85] * 12}
    debut, pts = iv._points([ll], DEBUT)
    assert debut == DEBUT and len(pts) == 12 and all(p[3] is None for p in pts)
    debut, pts = iv._points([ll, {"type": "time", "data": [None, 10, *range(14, 54, 4)]}], DEBUT)
    assert (debut - DEBUT).total_seconds() == 10
    assert [p[3] for p in pts[:3]] == [None, 0, 4]

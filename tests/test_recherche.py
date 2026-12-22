"""Recherche globale, rythme d'un objectif annuel et comparaison à l'an dernier."""
from datetime import date, datetime, timedelta

import carnet_service as cs
import periodes_service as ps
import recherche_service as rs
import suivi_service as sv
from models import Activite, Objectif, SeancePrevue, Utilisateur

AUJ = date(2026, 12, 22)


def _act(user, jour, titre="Footing", sport="course", km=10.0, **k):
    return Activite(utilisateur_id=user.id, sport=sport, titre=titre, debut=datetime.combine(jour, datetime.min.time()).replace(hour=9),
                    distance_km=km, duree_sec=3000, **k)


def test_recherche_sans_accents_par_date_et_par_compte(db, user):
    autre = Utilisateur(email="autre@exemple.test", nom="Autre")
    db.add(autre)
    db.flush()
    db.add_all([
        _act(user, date(2026, 10, 4), "Forêt de Fontainebleau"),
        _act(user, date(2026, 3, 8), "Footing", notes="Passage par la forêt"),
        _act(autre, date(2026, 10, 4), "Forêt secrète"),
        SeancePrevue(utilisateur_id=user.id, jour=AUJ + timedelta(days=2), sport="course", titre="Fractionné en forêt"),
        Objectif(utilisateur_id=user.id, type="course", titre="Trail de la Forêt", date_cible=date(2027, 5, 1)),
    ])
    db.commit()
    r = rs.recherche_globale(db, user, "foret", AUJ)
    assert {s["titre"] for s in r["seances"]} == {"Forêt de Fontainebleau", "Footing"}
    assert [s["titre"] for s in r["plan"]] == ["Fractionné en forêt"]
    assert [o["titre"] for o in r["objectifs"]] == ["Trail de la Forêt"]
    r = rs.recherche_globale(db, user, "FORÊT octobre 2026", AUJ)
    assert [s["titre"] for s in r["seances"]] == ["Forêt de Fontainebleau"] and r["total_seances"] == 1
    assert rs.recherche_globale(db, user, "%", AUJ)["seances"] == []
    assert rs.recherche_globale(db, user, "", AUJ)["seances"] == []


def _objectif(user, d0, d1, cible=1000):
    return Objectif(utilisateur_id=user.id, type="perso", titre="Année", metrique="distance_km", sport="course",
                    date_debut=d0, date_cible=d1, valeur_cible=cible, statut="actif")


def test_rythme_restant_d_un_objectif_annuel(db, user):
    acts = [_act(user, date(2026, 6, 1), km=500), _act(user, AUJ - timedelta(days=3), km=40), _act(user, AUJ, sport="velo", km=99)]
    p = cs.progression_objectif(_objectif(user, date(2026, 1, 1), date(2026, 12, 31), 600), acts, AUJ)
    assert p["reste"] == 60 and p["rythme_4sem"] == 10
    assert p["necessaire_semaine"] == 42.0            # 60 km en 10 jours
    # Période pas commencée : ni projection ni retard, seulement le rythme de l'année
    p = cs.progression_objectif(_objectif(user, date(2027, 1, 1), date(2027, 12, 31), 1000), acts, AUJ)
    assert p["debute_dans_jours"] == 10 and "projection" not in p
    assert p["valeur_actuelle"] == 0 and p["necessaire_semaine"] == 19.2
    # Objectif atteint : plus rien à compter
    assert "reste" not in cs.progression_objectif(_objectif(user, date(2026, 1, 1), date(2026, 12, 31), 300), acts, AUJ)


def test_mois_compare_a_l_an_dernier_a_la_meme_date(db, user, monkeypatch):
    monkeypatch.setattr(sv, "aujourdhui", lambda u: AUJ)
    db.add_all([_act(user, date(2026, 12, 5), km=12), _act(user, date(2025, 12, 10), km=8), _act(user, date(2025, 12, 28), km=30)])
    db.commit()
    b = ps.bilan_periode(db, user, "mois", "2026-12")
    assert b["an_dernier"]["nb"] == 1                  # la sortie du 28 est postérieure au 22
    assert ps.bilan_periode(db, user, "mois", "2025-12")["an_dernier"] is None
    assert ps.bilan_periode(db, user, "semaine", None)["an_dernier"] is None

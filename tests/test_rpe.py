"""RPE estimé automatiquement : jamais sur une note de l'athlète, jamais sur une estimation de la montre."""
import json
from datetime import date, datetime

import carnet_service as cs
import rpe_service as rs
from models import Activite, SeancePrevue


def _act(db, user, jour, sport="course", duree_min=45, fc=None, fc_max=None, rpe=None, source=None, titre=None):
    a = Activite(utilisateur_id=user.id, sport=sport, debut=datetime(2026, 11, jour, 18), duree_sec=duree_min * 60,
                 fc_moyenne_bpm=fc, fc_max_bpm=fc_max, rpe=rpe, titre=titre,
                 details=json.dumps({"rpe_source": source}) if source else None)
    db.add(a)
    db.flush()
    return a


def _prevue(db, user, a, deroule, titre="Séance EMOM Push"):
    p = SeancePrevue(utilisateur_id=user.id, jour=date(2026, 11, 9), sport="muscu", titre=titre,
                     activite_id=a.id if a else None, deroule=json.dumps(deroule))
    db.add(p)
    db.flush()
    return p


def _exo(difficulte, duree_s=300, **k):
    return {"nom": "x", "series_prevues": 3, "series_faites": 3, "passe": False, "difficulte": difficulte,
            "duree_s": duree_s, **k}


def test_modele_de_depart_croissant_avec_la_fc(db, user):
    user.fc_repos = 55
    facile = _act(db, user, 2, sport="velo", duree_min=10, fc=105, fc_max=118)
    footing = _act(db, user, 3, duree_min=45, fc=140, fc_max=152)
    dur = _act(db, user, 4, duree_min=60, fc=168, fc_max=188)
    assert rs.completer(db, user) == 3
    assert facile.rpe < footing.rpe < dur.rpe
    assert facile.rpe <= 3 and dur.rpe >= 7
    for a in (facile, footing, dur):
        s = cs.serialiser_activite(a)
        assert s["rpe_estime"] is True and s["rpe_auto"] == {"v": rs.VERSION, "base": "fc"}
    assert rs.completer(db, user) == 0          # rien à refaire tant que rien n'a changé


def test_notes_et_estimations_montre_intactes(db, user):
    note = _act(db, user, 2, fc=150, fc_max=165, rpe=9)
    montre = _act(db, user, 3, fc=150, fc_max=165, rpe=2, source=cs.RPE_APPLE)
    vide = _act(db, user, 4, fc=150, fc_max=165)
    rs.completer(db, user)
    assert note.rpe == 9 and "rpe_source" not in cs._details_dict(note)
    assert montre.rpe == 2 and cs._details_dict(montre)["rpe_source"] == cs.RPE_APPLE
    assert vide.rpe is not None and cs._details_dict(vide)["rpe_source"] == cs.RPE_AUTO


def test_le_modele_apprend_des_notes(db, user):
    user.fc_repos = 55
    cible = _act(db, user, 20, fc=150, fc_max=165)
    rs.completer(db, user)
    avant = cible.rpe
    for j in range(1, 9):                         # l'athlète note bas ce niveau d'effort
        _act(db, user, j, fc=148 + j % 4, fc_max=163 + j % 3, rpe=3)
    rs.completer(db, user)
    assert cible.rpe < avant and cible.rpe <= 4   # l'estimation suit ses notes
    cs.confirmer_rpe(cible, 8)                    # il corrige : c'est sa note, plus une estimation
    rs.completer(db, user)
    assert cible.rpe == 8 and not cs._rpe_estime(cible.details)
    assert cs.serialiser_activite(cible)["rpe_estime"] is False


def test_nos_estimations_ne_servent_pas_d_exemples(db, user):
    a = _act(db, user, 2, fc=150, fc_max=165)
    b = _act(db, user, 3, fc=150, fc_max=165)
    rs.completer(db, user)
    assert a.rpe == b.rpe
    a.rpe = 1.0                                   # estimation faussée, toujours marquée « estimée »
    rs.completer(db, user)
    assert a.rpe == b.rpe                         # recalculée, et sans effet sur les autres


def test_muscu_sans_reperes_reste_a_noter(db, user):
    a = _act(db, user, 2, sport="muscu", fc=100, fc_max=140)
    assert rs.completer(db, user) == 0 and a.rpe is None


def test_muscu_mediane_peu_sure(db, user):
    for j, r in enumerate((4, 6, 8), start=1):
        _act(db, user, j, sport="muscu", rpe=r)
    a = _act(db, user, 9, sport="muscu", fc=100, fc_max=140)
    rs.completer(db, user)
    assert a.rpe == 6
    assert cs.serialiser_activite(a)["rpe_auto"] == {"v": rs.VERSION, "base": "mediane", "confiance": "faible"}
    assert not cs.rpe_fiable(a)                   # jamais comparée à l'effort prévu au plan


def test_muscu_d_apres_la_seance_guidee(db, user):
    facile = _act(db, user, 2, sport="muscu")
    dure = _act(db, user, 3, sport="muscu")
    _prevue(db, user, facile, {"exercices": [_exo("facile"), _exo("facile"), _exo("correct")]})
    _prevue(db, user, dure, {"exercices": [_exo("dur"), _exo("dur"), _exo("echec"), _exo(None, None)]})
    rs.completer(db, user)
    assert facile.rpe == 5 and dure.rpe == 9
    assert cs.serialiser_activite(dure)["rpe_auto"] == {"v": rs.VERSION, "base": "deroule"}
    assert cs.rpe_fiable(dure)


def test_amrap_non_note_prend_la_mediane_du_genre(db, user):
    for j, r in enumerate((7, 7, 8), start=1):
        _act(db, user, j, sport="muscu", rpe=r, titre="AMRAP - Full body")
    _act(db, user, 4, sport="muscu", rpe=3, titre="Séance pull")
    a = _act(db, user, 9, sport="muscu", titre="Séance AMRAP Full Body")
    _prevue(db, user, a, {"amrap": [{"minutes": 20, "tours": 5, "passe": False, "difficulte": None}],
                          "exercices": [_exo(None, 1200, amrap_min=20), _exo("facile", 200), _exo("facile", 200)]})
    rs.completer(db, user)
    assert a.rpe == 7
    assert cs.serialiser_activite(a)["rpe_auto"]["confiance"] == "faible"   # le gros de la séance n'est pas noté


def test_effort_global_de_la_seance_guidee(db, user):
    a = _act(db, user, 2, sport="muscu")
    p = _prevue(db, user, a, {"effort_global": 8, "exercices": [_exo("facile")]})
    rs.completer(db, user)
    assert a.rpe == 8 and cs.rpe_note(a)          # note de l'athlète, pas une estimation
    # une activité déjà notée à la main garde sa note
    cs.confirmer_rpe(a, 5)
    assert cs.reporter_effort(p, a) is False and a.rpe == 5


def test_effort_global_reporte_au_rattachement(db, user):
    a = _act(db, user, 2, sport="muscu")
    rs_avant = a.rpe
    p = _prevue(db, user, None, {"effort_global": 7, "exercices": []})
    cs._relier(p, a)
    assert rs_avant is None and a.rpe == 7 and cs.rpe_note(a)


def test_reimport_sans_rpe_garde_la_marque(db, user):
    a, _ = cs.importer_activite(db, user.id, "csv", {"sport": "course", "debut": datetime(2026, 11, 5, 18),
                                                     "duree_sec": 2700, "fc_moyenne_bpm": 150, "fc_max_bpm": 165},
                                id_externe="x1")
    db.flush()
    rs.completer(db, user)
    assert cs._rpe_estime(a.details)
    cs.importer_activite(db, user.id, "csv", {"sport": "course", "debut": datetime(2026, 11, 5, 18),
                                              "duree_sec": 2700, "details": {"origine": "csv"}}, id_externe="x1")
    assert cs._rpe_estime(a.details) and cs._details_dict(a)["origine"] == "csv"


# ── Routes ──────────────────────────────────────────────────────────────────

def _api(db):
    from fastapi.testclient import TestClient
    from deps import _create_token
    from main import app
    from models import Utilisateur

    u = Utilisateur(email=f"rpe-{db.query(Utilisateur).count()}@exemple.test", prenom="Rpe", nom="Test",
                    fc_max=190, fc_repos=55, password_hash="empreinte-factice")
    db.add(u)
    db.commit()
    return TestClient(app), u, {"Authorization": f"Bearer {_create_token(u)}"}


def test_modifier_le_titre_ne_confirme_pas_l_estimation(db):
    client, u, h = _api(db)
    a = _act(db, u, 2, fc=150, fc_max=165)
    rs.completer(db, u)
    db.commit()
    vue = client.get("/api/activites", headers=h).json()
    vue = next(x for x in (vue["activites"] if isinstance(vue, dict) else vue) if x["id"] == a.id)
    assert vue["rpe_estime"] is True and vue["rpe_auto"]["base"] == "fc"
    corps = {k: vue[k] for k in ("sport", "debut", "duree_sec", "fc_moyenne_bpm", "fc_max_bpm", "rpe", "details")}

    # on ne change que le titre : l'effort reste une estimation
    r = client.put(f"/api/activites/{a.id}", headers=h, json={**corps, "titre": "Footing du soir", "rpe_confirme": False})
    assert r.status_code == 200 and r.json()["rpe_estime"] is True and r.json()["titre"] == "Footing du soir"
    # la même note touchée dans le formulaire : confirmée
    r = client.put(f"/api/activites/{a.id}", headers=h, json={**corps, "rpe_confirme": True})
    assert r.json()["rpe_estime"] is False and r.json()["rpe"] == vue["rpe"] and r.json()["rpe_auto"] is None


def test_note_en_un_geste_depuis_la_liste(db):
    client, u, h = _api(db)
    a = _act(db, u, 2, fc=150, fc_max=165)
    autre = _act(db, user=_api(db)[1], jour=3, fc=150, fc_max=165)
    rs.completer(db, u)
    db.commit()
    r = client.put(f"/api/activites/{a.id}/rpe", headers=h, json={"rpe": 8})
    assert r.status_code == 200 and r.json()["rpe"] == 8 and r.json()["rpe_estime"] is False
    db.refresh(a)
    assert cs.rpe_note(a) and "rpe_auto" not in cs._details_dict(a)
    assert client.put(f"/api/activites/{a.id}/rpe", headers=h, json={"rpe": 11}).status_code == 422
    assert client.put(f"/api/activites/{autre.id}/rpe", headers=h, json={"rpe": 5}).status_code == 404


def test_la_synchro_complete_les_rpe(monkeypatch, db, user):
    """À chaque synchro Intervals, les séances sans note reçoivent leur estimation ; une note reste intacte."""
    import intervals_service as iv

    user.fc_repos = 55
    user.intervals_cle = "cle-factice"
    sans_note = _act(db, user, 5, duree_min=45, fc=142, fc_max=155)
    notee = _act(db, user, 6, duree_min=50, fc=165, fc_max=185, rpe=4)
    monkeypatch.setattr(iv, "_appel", lambda *a, **k: [])
    bilan = iv.synchroniser(db, user, force=True)
    assert bilan["rpe_estimes"] == 1
    assert sans_note.rpe is not None and cs.serialiser_activite(sans_note)["rpe_auto"]["base"] == "fc"
    assert notee.rpe == 4 and not cs.serialiser_activite(notee)["rpe_estime"]

"""Horloge du matin : échéance, attente des mesures de la nuit, passage sans doublon."""
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

import horloge_matin
import suivi_service as sv
from models import MesureSante, Utilisateur

PARIS = ZoneInfo("Europe/Paris")


@pytest.fixture(autouse=True)
def horloge_vierge(db):
    """Aucun compte des autres tests ne doit être « dû » pendant ceux-ci."""
    horloge_matin._remettre_a_zero()
    db.query(Utilisateur).filter(Utilisateur.intervals_cle.isnot(None)).update({Utilisateur.intervals_cle: None})
    db.commit()
    yield
    horloge_matin._remettre_a_zero()


def _a(heure: str, monkeypatch):
    """Fige l'heure locale lue par le service (aujourd'hui, à l'heure donnée, à Paris)."""
    h, m = map(int, heure.split(":"))
    now = datetime.now(PARIS).replace(hour=h, minute=m, second=0, microsecond=0)
    monkeypatch.setattr(sv, "maintenant_dans", lambda fuseau=None: now)
    return now


def _relie(db, user, heure="07:30"):
    user.intervals_cle = "cle-factice"
    user.notif_matin_heure = heure
    user.notif_matin_le = None
    db.commit()
    return user


def test_l_horloge_ne_tourne_pas_sans_la_variable(monkeypatch):
    monkeypatch.delenv("HORLOGE_MATIN", raising=False)
    assert horloge_matin.demarrer() is False
    assert horloge_matin._fil is None


def test_echeance_a_l_heure_choisie():
    jour = datetime(2026, 12, 5, tzinfo=PARIS)
    assert not sv.matin_du("07:30", None, jour.replace(hour=7, minute=29), avance_min=0)
    assert sv.matin_du("07:30", None, jour.replace(hour=7, minute=30), avance_min=0)
    assert sv.matin_du("07:30", None, jour.replace(hour=7, minute=20))  # secours GitHub : 10 min d'avance
    assert not sv.matin_du("07:30", None, jour.replace(hour=7, minute=19))
    assert not sv.matin_du("07:30", date(2026, 12, 5), jour.replace(hour=9))  # déjà partie ce jour-là
    assert sv.matin_du("07:30", date(2026, 12, 4), jour.replace(hour=9))


def test_attente_des_mesures_de_la_nuit(db, user, monkeypatch):
    user.notif_matin_heure = "07:30"
    db.commit()
    now = _a("07:30", monkeypatch)
    auj, hier = now.date(), now.date() - timedelta(days=1)
    assert sv.mesures_du_matin_attendues(db, user) is False  # aucune mesure la veille : rien à attendre
    db.add(MesureSante(utilisateur_id=user.id, type="vfc", jour=hier, valeur=62))
    db.commit()
    assert sv.mesures_du_matin_attendues(db, user) is True   # la VFC de ce matin n'est pas encore arrivée
    assert sv.mesures_du_matin_attendues(db, user, now.replace(hour=9, minute=30)) is False  # 2 h : on n'attend plus
    db.add(MesureSante(utilisateur_id=user.id, type="vfc", jour=auj, valeur=58))
    db.commit()
    assert sv.mesures_du_matin_attendues(db, user) is False


def test_passage_matin_patiente_puis_envoie_une_seule_fois(db, user, monkeypatch):
    from routers import intervals
    _relie(db, user)
    now = _a("07:35", monkeypatch)
    db.add(MesureSante(utilisateur_id=user.id, type="vfc", jour=now.date() - timedelta(days=1), valeur=62))
    db.commit()
    forces, envois = [], []
    monkeypatch.setattr(intervals, "_synchroniser", lambda db, user, force: forces.append(force) or {})
    monkeypatch.setattr(sv, "notifications_matin", lambda db, user: envois.append(user.id) or {"envoyees": 2})

    assert intervals.passage_matin(db, user, force=False)["notifications"] == {"attente_mesures": True}
    assert not envois and user.notif_matin_le is None and forces == [False]

    db.add(MesureSante(utilisateur_id=user.id, type="vfc", jour=now.date(), valeur=58))
    db.commit()
    assert intervals.passage_matin(db, user)["notifications"] == {"envoyees": 2}
    assert forces[-1] is True  # sans consigne : synchro complète tant que la notification n'est pas partie
    assert intervals.passage_matin(db, user)["notifications"] == {"deja_envoyee": True}
    assert envois == [user.id] and user.notif_matin_le == now.date()


def test_un_tour_d_horloge(db, user, monkeypatch):
    from routers import intervals
    _relie(db, user, "07:30")
    appels = []

    def faux_passage(session, compte, *args, **kwargs):
        appels.append((compte.id, kwargs.get("force")))
        if len(appels) == 1:
            return {"notifications": {"attente_mesures": True}}
        compte.notif_matin_le = sv.aujourdhui(compte)
        session.commit()
        return {"notifications": {"envoyees": 1}}

    monkeypatch.setattr(intervals, "passage_matin", faux_passage)
    t0 = datetime(2026, 12, 5, 6, 0)

    _a("07:29", monkeypatch)
    assert horloge_matin.passage(t0) == 0 and not appels              # pas encore l'heure
    _a("07:30", monkeypatch)
    assert horloge_matin.passage(t0) == 1                             # à l'heure : premier essai, synchro complète
    assert appels == [(user.id, True)]
    assert horloge_matin.passage(t0 + timedelta(minutes=5)) == 0      # mesures attendues : pas avant un quart d'heure
    assert horloge_matin.passage(t0 + timedelta(minutes=16)) == 1     # nouvel essai, synchro ordinaire
    assert appels[-1] == (user.id, False)
    assert horloge_matin.passage(t0 + timedelta(minutes=40)) == 0     # partie : plus rien aujourd'hui
    assert len(appels) == 2


def test_l_horloge_relit_les_comptes_quand_l_heure_change(db, user, monkeypatch):
    from routers import intervals
    _relie(db, user, "09:00")
    appels = []
    monkeypatch.setattr(intervals, "passage_matin",
                        lambda session, compte, *a, **k: appels.append(compte.id) or {"notifications": {"erreur": True}})
    t0 = datetime(2026, 12, 5, 6, 0)
    _a("08:00", monkeypatch)
    assert horloge_matin.passage(t0) == 0
    user.notif_matin_heure = "08:00"
    db.commit()
    assert horloge_matin.passage(t0) == 0          # l'ancienne heure est encore en mémoire
    horloge_matin.oublier()                        # ce que fait PUT /api/push/heure
    assert horloge_matin.passage(t0) == 1 and appels == [user.id]
    assert horloge_matin.passage(t0 + timedelta(minutes=5)) == 0   # erreur : nouvel essai un quart d'heure plus tard
    assert horloge_matin.passage(t0 + timedelta(minutes=15)) == 1


def test_un_passage_en_echec_n_arrete_pas_l_horloge(db, user, monkeypatch):
    from fastapi import HTTPException
    from routers import intervals
    _relie(db, user, "07:30")

    def en_panne(session, compte, *a, **k):
        raise HTTPException(502, "Intervals.icu ne répond pas")

    monkeypatch.setattr(intervals, "passage_matin", en_panne)
    _a("07:45", monkeypatch)
    t0 = datetime(2026, 12, 5, 6, 0)
    assert horloge_matin.passage(t0) == 1
    assert horloge_matin.passage(t0 + timedelta(minutes=1)) == 0

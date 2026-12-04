"""
Horloge du matin : le serveur tient l'heure lui-même.

Un fil d'exécution regarde chaque minute si l'heure choisie dans le Profil est atteinte pour un compte
relié à Intervals.icu ; il lance alors la synchro du matin puis les notifications du jour
(routers/intervals.passage_matin). La tâche planifiée GitHub ne sert plus que de secours : elle passe
trop irrégulièrement pour tenir un horaire.

La base n'est interrogée que lorsqu'un compte est dû : les heures de chacun sont gardées en mémoire
(relues une fois par jour, ou dès qu'un compte change son heure ou sa connexion Intervals), pour ne pas
tenir la base éveillée toute la journée.

Actif seulement si HORLOGE_MATIN=1 (posé dans le Dockerfile) : jamais en local ni pendant les tests.
"""
from __future__ import annotations

import logging
import os
import threading
from datetime import date, datetime, timedelta
from typing import Optional

import suivi_service as sv
from database import SessionLocal
from models import Utilisateur

_log = logging.getLogger(__name__)

TIC_S = 60                                           # l'heure est regardée chaque minute, en mémoire
RELECTURE = timedelta(hours=24)                      # relecture des comptes
REESSAI_ATTENTE = timedelta(minutes=15, seconds=30)  # mesures de la nuit pas encore là : après la prochaine synchro permise
REESSAI_ERREUR = timedelta(minutes=15)               # Intervals ou la base indisponible
REESSAI_CHARGEMENT = timedelta(minutes=5)

_verrou = threading.Lock()
_comptes: Optional[dict[int, tuple[str, Optional[str], Optional[date]]]] = None  # id → (heure, fuseau, envoyée le)
_lus_le: Optional[datetime] = None
_pas_avant: dict[int, datetime] = {}                 # prochain essai permis, par compte
_premier_essai: dict[int, date] = {}                 # jour du dernier premier essai, par compte
_chargement_pas_avant: Optional[datetime] = None
_fil: Optional[threading.Thread] = None
_arret = threading.Event()


def active() -> bool:
    return os.getenv("HORLOGE_MATIN") == "1"


def oublier() -> None:
    """Un compte a changé son heure ou sa connexion Intervals : les comptes seront relus au prochain passage."""
    global _comptes
    with _verrou:
        _comptes = None


def _fiche(user: Utilisateur) -> tuple[str, Optional[str], Optional[date]]:
    return sv.heure_notif(user), user.fuseau_horaire, user.notif_matin_le


def _charger(maintenant: datetime) -> None:
    global _comptes, _lus_le
    db = SessionLocal()
    try:
        comptes = {u.id: _fiche(u) for u in db.query(Utilisateur).filter(Utilisateur.intervals_cle.isnot(None))}
    finally:
        db.close()
    with _verrou:
        _comptes, _lus_le = comptes, maintenant


def comptes_dus(maintenant: Optional[datetime] = None) -> list[int]:
    """Comptes dont l'heure est atteinte et dont la notification du jour n'est pas partie (lecture en mémoire)."""
    maintenant = maintenant or datetime.utcnow()
    with _verrou:
        comptes = dict(_comptes or {})
    return [uid for uid, (heure, fuseau, envoyee_le) in comptes.items()
            if _pas_avant.get(uid, maintenant) <= maintenant
            and sv.matin_du(heure, envoyee_le, sv.maintenant_dans(fuseau), avance_min=0)]


def _passer(uid: int, maintenant: datetime) -> dict:
    """Synchro du matin et notifications d'un compte ; note en mémoire la suite à donner."""
    from routers import intervals  # import tardif : ce module est lui-même importé par le routeur
    db = SessionLocal()
    try:
        user = db.get(Utilisateur, uid)
        if not user or not user.intervals_cle:
            with _verrou:
                (_comptes or {}).pop(uid, None)
            return {"ignore": True}
        jour = sv.aujourdhui(user)
        premier = _premier_essai.get(uid) != jour
        _premier_essai[uid] = jour
        # Premier essai du jour : synchro complète. Ensuite (attente des mesures) : au plus une par quart d'heure.
        res = intervals.passage_matin(db, user, force=premier) or {}
        notif = res.get("notifications") or {}
        with _verrou:
            if _comptes is not None:
                _comptes[uid] = _fiche(user)
        if notif.get("attente_mesures"):
            _pas_avant[uid] = maintenant + REESSAI_ATTENTE
        elif notif.get("erreur") or "prevue_a" in notif:
            _pas_avant[uid] = maintenant + REESSAI_ERREUR
        else:
            _pas_avant.pop(uid, None)
        return notif
    except Exception:
        db.rollback()
        _pas_avant[uid] = maintenant + REESSAI_ERREUR
        _log.warning("Horloge du matin : passage en échec pour un compte, nouvel essai dans un quart d'heure", exc_info=True)
        return {"erreur": True}
    finally:
        db.close()


def passage(maintenant: Optional[datetime] = None) -> int:
    """Un tour d'horloge : relit les comptes si besoin, puis traite ceux dont l'heure est atteinte."""
    global _chargement_pas_avant
    maintenant = maintenant or datetime.utcnow()
    with _verrou:
        a_relire = _comptes is None or _lus_le is None or maintenant - _lus_le >= RELECTURE
    if a_relire:
        if _chargement_pas_avant and maintenant < _chargement_pas_avant:
            return 0
        try:
            _charger(maintenant)
            _chargement_pas_avant = None
        except Exception:
            _chargement_pas_avant = maintenant + REESSAI_CHARGEMENT
            _log.warning("Horloge du matin : lecture des comptes en échec, nouvel essai dans 5 min", exc_info=True)
            return 0
    dus = comptes_dus(maintenant)
    for uid in dus:
        if _arret.is_set():
            break
        _passer(uid, maintenant)
    return len(dus)


def _tourner() -> None:
    _log.info("Horloge du matin démarrée")
    while not _arret.is_set():
        try:
            passage()
        except Exception:
            _log.exception("Horloge du matin : tour en échec")
        _arret.wait(TIC_S)


def demarrer() -> bool:
    """Lance l'horloge (une seule fois, et seulement si HORLOGE_MATIN=1)."""
    global _fil
    if not active() or (_fil and _fil.is_alive()):
        return False
    _arret.clear()
    _fil = threading.Thread(target=_tourner, name="horloge-matin", daemon=True)
    _fil.start()
    return True


def arreter() -> None:
    global _fil
    _arret.set()
    if _fil and _fil.is_alive():
        _fil.join(timeout=20)  # laisse finir un envoi en cours
    _fil = None


def _remettre_a_zero() -> None:
    """Pour les tests : oublie tout ce qui est gardé en mémoire."""
    global _comptes, _lus_le, _chargement_pas_avant
    with _verrou:
        _comptes, _lus_le = None, None
    _chargement_pas_avant = None
    _pas_avant.clear()
    _premier_essai.clear()

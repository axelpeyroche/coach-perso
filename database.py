"""
Configuration de la connexion SQLAlchemy et utilitaires de session.
"""

import logging
import os

from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from models import Base

logger = logging.getLogger(__name__)

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./carnet.db")

# Certains hébergeurs fournissent une URL postgres:// — SQLAlchemy requiert postgresql://
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql://", 1)

engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    pool_recycle=300,
    connect_args={"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {},
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def creer_tables() -> None:
    """Crée toutes les tables si elles n'existent pas encore, et applique les migrations."""
    Base.metadata.create_all(bind=engine)
    # Migrations manuelles pour les colonnes ajoutées après la création initiale
    _migrations = [
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS fc_max INTEGER",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS fc_repos INTEGER",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS fc_seuil INTEGER",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS poids_kg FLOAT",
        # Auth + onboarding
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS password_hash VARCHAR(255)",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS prenom VARCHAR(120)",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS sexe VARCHAR(10)",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS onboarding_complet BOOLEAN DEFAULT FALSE",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS type_programme VARCHAR(20)",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS seances_semaine INTEGER",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS seances_course_semaine INTEGER",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS seances_muscu_semaine INTEGER",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS frequence_tests_semaines INTEGER DEFAULT 8",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS objectif_type VARCHAR(20)",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS historique_perf TEXT",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS type_course VARCHAR(20)",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS type_muscu VARCHAR(20)",
        # Token d'import iOS Shortcuts
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS import_token VARCHAR(64)",
        # Mode de génération du programme (auto vs manuel)
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS programme_auto BOOLEAN DEFAULT TRUE",
        # Nombre de séances vélo par semaine
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS seances_velo_semaine INTEGER",
        # Photo de profil (remplace le stockage localStorage côté frontend)
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS photo_url TEXT",
        # Fuseau horaire IANA de l'utilisateur
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS fuseau_horaire VARCHAR(50)",
        # Carnet : lien d'analyse + connexion Strava
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS analyse_token VARCHAR(64)",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS strava_athlete_id INTEGER",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS strava_access_token VARCHAR(255)",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS strava_refresh_token VARCHAR(255)",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS strava_expires_at INTEGER",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS strava_derniere_synchro TIMESTAMP",
        # Token Claude (plan d'entraînement)
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS claude_token VARCHAR(64)",
        # Séances reçues automatiquement puis supprimées
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS seances_ignorees TEXT",
        # Synchro Intervals.icu (séances + tracés GPS)
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS intervals_athlete_id VARCHAR(30)",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS intervals_cle VARCHAR(100)",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS intervals_derniere_synchro TIMESTAMP",
        # Index sur les clés étrangères, absents des tables déjà existantes en
        # production (Base.metadata.create_all ne les crée que sur les tables neuves).
        "CREATE INDEX IF NOT EXISTS idx_poids_utilisateurs_utilisateur_id ON poids_utilisateurs (utilisateur_id)",
        "CREATE INDEX IF NOT EXISTS idx_objectifs_course_utilisateur_id ON objectifs_course (utilisateur_id)",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS notif_matin_heure VARCHAR(5)",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS notif_matin_le DATE",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS rappel_poids_jour INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS filtres_carnet TEXT",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS taille_cm FLOAT",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS besoin_sommeil_h FLOAT",
        # Adresse (domicile) pour centrer la carte des tracés
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS adresse VARCHAR(300)",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS adresse_lat FLOAT",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS adresse_lon FLOAT",
        # Séance de muscu guidée (mode « séance en cours ») : déroulé et ressentis
        "ALTER TABLE seances_prevues ADD COLUMN IF NOT EXISTS deroule TEXT",
        # Parcours lié à un objectif de course (prédiction par tronçon)
        "ALTER TABLE objectifs ADD COLUMN IF NOT EXISTS itineraire_id INTEGER",
        # Notifications réglables une par une, check-list de préparation de course
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS notifs_reglages TEXT",
        "ALTER TABLE objectifs ADD COLUMN IF NOT EXISTS preparation TEXT",
        # Ouverture à d'autres comptes : consentement santé à l'inscription (colonne vide pour les comptes existants)
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS consentement_sante_le TIMESTAMP",
        # Assistant de connexion : marque de la montre (conseils du diagnostic)
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS montre VARCHAR(20)",
        # Éditeur de séance par blocs et envoi des séances sur la montre (via Intervals.icu)
        "ALTER TABLE seances_prevues ADD COLUMN IF NOT EXISTS structure TEXT",
        "ALTER TABLE seances_prevues ADD COLUMN IF NOT EXISTS envoi_montre TEXT",
        # Assistant « Mon IA crée mon plan » : réponses de l'utilisateur (objectif, disponibilités, contraintes)
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS reglages_ia TEXT",
        # VMA d'un test saisie à la main (distance réelle sur piste, que le GPS mesure mal)
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS vma_test_kmh FLOAT",
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS vma_test_le DATE",
        # Récap de l'année en stories : années déjà ouvertes depuis l'annonce (l'annonce ne revient pas)
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS recaps_vus TEXT",
        # Récaps consultables sans limite : ce que le Profil ne garde pas d'une année à l'autre (VMA du test)
        "ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS recaps_memo TEXT",
        # Version du calcul du D+ des tracés : les tracés d'une ancienne version sont recalculés
        "ALTER TABLE traces_gps ADD COLUMN IF NOT EXISTS dplus_v INTEGER",
        # Séance « Autre » rattachée à la main à une séance prévue : elle prend le sport du plan
        "UPDATE activites SET sport = p.sport FROM seances_prevues p "
        "WHERE p.activite_id = activites.id AND p.lien_manuel AND activites.sport = 'autre' AND p.sport <> 'autre'",
    ]
    with engine.begin() as conn:
        for stmt in _migrations:
            try:
                # Savepoint par instruction : une migration qui échoue (ex. clause
                # non supportée par SQLite en local) ne doit pas invalider la
                # transaction pour les instructions suivantes.
                with conn.begin_nested():
                    conn.execute(text(stmt))
            except Exception:
                if not DATABASE_URL.startswith("sqlite"):
                    logger.warning("Migration ignorée (échec) : %s", stmt)
                elif " ADD COLUMN IF NOT EXISTS " in stmt:
                    # SQLite (aperçu local) ignore « IF NOT EXISTS » : nouvel essai sans, sans effet si la colonne existe
                    try:
                        with conn.begin_nested():
                            conn.execute(text(stmt.replace(" IF NOT EXISTS", "")))
                    except Exception:
                        pass


def obtenir_session():
    """Dépendance FastAPI — fournit une session et la ferme après la requête."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

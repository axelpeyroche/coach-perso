"""
Client en ligne de commande du carnet, utilisé par Claude Code pour analyser
les séances et envoyer le plan d'entraînement.

Configuration (variables d'environnement ou fichier `.env` à la racine du dépôt) :
    CARNET_TOKEN=...   token Claude (Sources → « Plan avec Claude Code »)
    CARNET_API=...     facultatif, défaut https://p01--mon-carnet--fqnw5psrcspx.code.run/api

Exemples :
    python outils/carnet.py export                  # carnet complet en Markdown
    python outils/carnet.py export --format json -o carnet.json
    python outils/carnet.py plan                    # semaine passée + 4 semaines
    python outils/carnet.py plan --depuis 2026-10-05 --jusqu-a 2026-10-11
    python outils/carnet.py envoyer plan.json       # crée / met à jour (id_externe)
    python outils/carnet.py envoyer plan.json --remplacer 2026-10-05 2026-10-11
    python outils/carnet.py supprimer 2026-10-07-seuil
    python outils/carnet.py pictos                  # pictogrammes d'exercices déjà connus
    python outils/carnet.py animations --json       # animations 3D d'exercices déjà connues

Format de plan.json : une liste de séances, ou {"seances": [...], "remplacer": {"depuis", "jusqu_a"}}.
Séance : sport, titre, et au choix jour (AAAA-MM-JJ), description, duree_min,
distance_km, dplus_m, rpe_cible (1-10), ordre, id_externe, objectif_id.
`jour` ne fixe que la semaine de la séance (n'importe quel jour de cette semaine ;
absent = semaine en cours) : l'athlète choisit lui-même ses jours. `ordre` donne
l'ordre conseillé dans la semaine. Une séance est validée par une activité de la
même semaine et de la même famille de sport (durée >= 40 % de la durée prévue).

Pictogrammes : {"seances": [...], "pictogrammes": {"Nom de l'exercice": ["M3 3h18", ...]}}
donne le dessin d'un nouvel exercice de muscu (tracés SVG au trait dans un carré
24 × 24, tête = cercle en arcs « a »). `envoyer` liste les exercices encore sans pictogramme
et ceux qui empruntent celui d'un exercice voisin.

Animations : {"seances": [...], "animations": {"Nom de l'exercice": {"poses": ..., "phases": ...}}}
donne le mouvement 3D d'un nouvel exercice (format décrit dans animations.py, exemples avec
`animations --json`). `envoyer` liste de même les exercices sans animation.
"""

from __future__ import annotations

import argparse
import gzip
import http.client
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

API_DEFAUT = "https://p01--mon-carnet--fqnw5psrcspx.code.run/api"
RACINE = Path(__file__).resolve().parent.parent


def _config() -> tuple[str, str]:
    env = {}
    fichier = RACINE / ".env"
    if fichier.exists():
        for ligne in fichier.read_text(encoding="utf-8").splitlines():
            if "=" in ligne and not ligne.lstrip().startswith("#"):
                k, v = ligne.split("=", 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
    token = os.environ.get("CARNET_TOKEN") or env.get("CARNET_TOKEN")
    api = (os.environ.get("CARNET_API") or env.get("CARNET_API") or API_DEFAUT).rstrip("/")
    if not token:
        sys.exit("CARNET_TOKEN absent : ajoute-le dans .env (Sources → « Plan avec Claude Code »).")
    return api, token


def _appel(methode: str, chemin: str, params: dict | None = None, corps=None):
    api, token = _config()
    url = f"{api}{chemin}"
    if params:
        url += "?" + urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})
    data = json.dumps(corps).encode("utf-8") if corps is not None else None
    req = urllib.request.Request(url, data=data, method=methode, headers={
        "X-Carnet-Token": token, "Content-Type": "application/json", "User-Agent": "carnet-cli",
        # Réponse compressée : l'export passe de 850 ko à une centaine, il se coupe bien moins
        "Accept-Encoding": "gzip",
    })
    # Une lecture coupée se relance sans risque ; une écriture jamais (elle a pu passer)
    essais = 5 if methode == "GET" else 1
    for n in range(1, essais + 1):
        try:
            # Marge pour les calculs longs (le serveur ne dort pas sur Northflank)
            with urllib.request.urlopen(req, timeout=120) as r:
                octets = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    octets = gzip.decompress(octets)
                brut = octets.decode("utf-8")
                return json.loads(brut) if "json" in r.headers.get("Content-Type", "") else brut
        except urllib.error.HTTPError as e:
            sys.exit(f"Erreur {e.code} : {e.read().decode('utf-8', 'replace')}")
        except (http.client.HTTPException, EOFError, gzip.BadGzipFile, ConnectionError, TimeoutError,
                urllib.error.URLError) as e:
            if n == essais:
                suite = "" if methode == "GET" else " L'écriture a pu passer : vérifier avant de recommencer."
                sys.exit(f"Connexion interrompue ({type(e).__name__}) après {n} essai(s).{suite}")
            time.sleep(2 * n)


def cmd_export(a):
    res = _appel("GET", "/claude/export", {"format": a.format})
    texte = json.dumps(res, ensure_ascii=False, indent=2) if not isinstance(res, str) else res
    if a.sortie:
        Path(a.sortie).write_text(texte, encoding="utf-8")
        print(f"Export écrit dans {a.sortie}")
    else:
        print(texte)


STATUTS = {"realisee": "✓ faite", "sautee": "✗ sautée", "a_venir": "à faire",
           "aujourdhui": "aujourd'hui", "manquee": "non faite"}


def cmd_plan(a):
    res = _appel("GET", "/claude/plan", {"depuis": a.depuis, "jusqu_a": a.jusqu_a})
    if a.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return
    print(f"Plan du {res['depuis']} au {res['jusqu_a']} — {len(res['seances'])} séance(s)")
    for s in res["seances"]:
        prevu = " · ".join(x for x in [
            f"{s['duree_min']} min" if s["duree_min"] else "",
            f"{s['distance_km']:g} km" if s["distance_km"] else "",
            f"RPE {s['rpe_cible']:g}" if s["rpe_cible"] else "",
        ] if x)
        ligne = f"sem. {s.get('semaine', s['jour'])}  {s['sport_label']:<14} {s['titre']:<38} {prevu:<26} {STATUTS.get(s['statut'], s['statut'])}"
        act = s.get("activite")
        if act:
            ligne += f"  → {act['duree_str'] or ''} {str(act['distance_km']) + ' km' if act['distance_km'] else ''}" \
                     f"{' ' + act['allure_str'] if act['allure_str'] else ''}" \
                     f"{' FC ' + str(act['fc_moyenne_bpm']) if act['fc_moyenne_bpm'] else ''}" \
                     f"{' RPE ' + format(act['rpe'], 'g') if act['rpe'] is not None else ''}"
        if s.get("commentaire"):
            ligne += f"  « {s['commentaire']} »"
        if s.get("deroule"):
            ligne += f"  [{texte_deroule(s['deroule'])}]"
        print(ligne + f"   [{s['id_externe']}]")



def texte_deroule(d: dict) -> str:
    """Résumé d'une séance guidée : séries faites, difficulté et ressenti par exercice."""
    parties = []
    for e in d.get("exercices") or []:
        if e.get("passe"):
            parties.append(f"{e.get('nom')} : passé")
            continue
        t = f"{e.get('nom')} {e.get('series_faites')}/{e.get('series_prevues')}"
        if e.get("difficulte"):
            t += f" ({e['difficulte']})"
        if (e.get("ressenti") or "").strip():
            t += f" : « {e['ressenti'].strip()} »"
        parties.append(t)
    duree = d.get("duree_s") or 0
    return f"séance guidée {round(duree / 60)} min · " + " ; ".join(parties)


def cmd_envoyer(a):
    contenu = json.loads(Path(a.fichier).read_text(encoding="utf-8"))
    corps = {"seances": contenu} if isinstance(contenu, list) else contenu
    if a.remplacer:
        corps["remplacer"] = {"depuis": a.remplacer[0], "jusqu_a": a.remplacer[1]}
    if a.corriger:
        corps["corriger"] = True
    res = _appel("POST", "/claude/plan", corps=corps)
    print(f"{res['cree']} créée(s), {res['maj']} mise(s) à jour, {res['supprime']} supprimée(s)")
    if res.get("conserve"):
        print(f"{res['conserve']} séance(s) déjà réalisée(s) laissée(s) telle(s) quelle(s) (--corriger pour les réécrire)")
    if res.get("pictogrammes"):
        print(f"{res['pictogrammes']} pictogramme(s) enregistré(s)")
    if res.get("pictogrammes_manquants"):
        print("Exercices sans pictogramme (à ajouter dans \"pictogrammes\" puis renvoyer) :")
        for nom in res["pictogrammes_manquants"]:
            print(f"  - {nom}")
    if res.get("pictogrammes_approchants"):
        print("Exercices qui reprennent le pictogramme d'un voisin (à dessiner si le mouvement diffère) :")
        for x in res["pictogrammes_approchants"]:
            print(f"  - {x['nom']} → « {x['pictogramme']} »")
    if res.get("animations"):
        print(f"{res['animations']} animation(s) enregistrée(s)")
    if res.get("animations_manquantes"):
        print("Exercices sans animation 3D (à ajouter dans \"animations\" puis renvoyer) :")
        for nom in res["animations_manquantes"]:
            print(f"  - {nom}")
    if res.get("animations_approchantes"):
        print("Exercices qui reprennent l'animation d'un voisin (à créer si le mouvement diffère) :")
        for x in res["animations_approchantes"]:
            print(f"  - {x['nom']} → « {x['animation']} »")


def cmd_pictos(a):
    for cle, traces in sorted(_appel("GET", "/claude/pictogrammes").items()):
        print(f"{cle} : {json.dumps(traces)}" if a.traces else cle)


def cmd_animations(a):
    cat = _appel("GET", "/claude/animations")
    if a.json:
        print(json.dumps(cat, ensure_ascii=False, indent=1))
    else:
        for cle in sorted(cat):
            print(cle)


def cmd_supprimer(a):
    _appel("DELETE", f"/claude/plan/{urllib.parse.quote(a.id_externe, safe='')}")
    print(f"Séance {a.id_externe} supprimée")


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    p = argparse.ArgumentParser(description="Client du carnet (analyse et plan)")
    sp = p.add_subparsers(dest="cmd", required=True)

    e = sp.add_parser("export", help="Export complet du carnet")
    e.add_argument("--format", choices=["md", "json", "csv"], default="md")
    e.add_argument("-o", "--sortie")
    e.set_defaults(f=cmd_export)

    pl = sp.add_parser("plan", help="Affiche le plan et ce qui a été réalisé")
    pl.add_argument("--depuis")
    pl.add_argument("--jusqu-a", dest="jusqu_a")
    pl.add_argument("--json", action="store_true")
    pl.set_defaults(f=cmd_plan)

    en = sp.add_parser("envoyer", help="Envoie un fichier de séances prévues")
    en.add_argument("fichier")
    en.add_argument("--remplacer", nargs=2, metavar=("DEPUIS", "JUSQU_A"),
                    help="Supprime les séances à venir de la période absentes du fichier")
    en.add_argument("--corriger", action="store_true",
                    help="Réécrit aussi le titre et la consigne des séances déjà réalisées (jamais par défaut)")
    en.set_defaults(f=cmd_envoyer)

    pi = sp.add_parser("pictos", help="Liste les pictogrammes d'exercices connus")
    pi.add_argument("--traces", action="store_true", help="Affiche aussi les tracés SVG")
    pi.set_defaults(f=cmd_pictos)

    an = sp.add_parser("animations", help="Liste les animations 3D d'exercices connues")
    an.add_argument("--json", action="store_true", help="Affiche le détail de chaque animation")
    an.set_defaults(f=cmd_animations)

    su = sp.add_parser("supprimer", help="Supprime une séance prévue")
    su.add_argument("id_externe")
    su.set_defaults(f=cmd_supprimer)

    a = p.parse_args()
    a.f(a)


if __name__ == "__main__":
    main()

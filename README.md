# Test Case Generator — Guide d'installation et d'utilisation

Cette application génère automatiquement des cas de test (scénarios BPMN + mutations)
à partir d'un document de processus (PDF, DOCX, TXT, MD), en utilisant un LLM local
(Ollama) et les stocke en YAML + historique MySQL.

L'application est composée de **3 parties** :
1. **Backend** Flask (Python) — génère les scénarios et expose une API
2. **Frontend** React (Vite) — interface web pour uploader un document et visualiser/éditer les résultats
3. **Ollama** — moteur LLM local qui tourne en arrière-plan (génère les scénarios)
4. **MySQL** (via WAMP) — stocke l'historique des générations

---

## 1. Pré-requis à installer

| Outil       | Version conseillée | Lien de téléchargement                                  |
|-------------|---------------------|----------------------------------------------------------|
| Python      | 3.10 ou plus         | https://www.python.org/downloads/                       |
| Node.js     | 18 ou plus           | https://nodejs.org/                                      |
| WAMP Server | dernière version     | https://www.wampserver.com/                              |
| Ollama      | dernière version     | https://ollama.com/download                              |
| Git (optionnel) | -               | https://git-scm.com/downloads                           |

> Vérifie l'installation avec : `python --version`, `node --version`, `npm --version`

---

## 2. Structure du projet

```
projet/
├── backend/
│   ├── appp.py            → serveur Flask (API)
│   ├── holaaa.py           → moteur de génération des scénarios (LLM + parsing)
│   ├── requirements.txt    → dépendances Python
│   └── output/             → fichiers .yaml générés (créé automatiquement)
├── frontend/
│   ├── src/
│   │   ├── Appp.jsx         → composant principal React (interface)
│   │   ├── main.jsx        → point d'entrée React
│   │   ├── index.css       → styles globaux
│   │   └── App.css         → styles (hérités du template, non utilisés activement)
│   ├── index.html
│   ├── package.json
│   └── vite.config.js
├── database_setup.sql      → script SQL pour créer la base de données
└── README.md                → ce fichier
```

---

## 3. Installation pas-à-pas

### Étape 1 — Installer et démarrer Ollama (le moteur LLM)

1. Télécharge et installe Ollama : https://ollama.com/download
2. Une fois installé, ouvre un terminal et télécharge le modèle utilisé par l'application :
   ```bash
   ollama pull llama3
   ```
3. Vérifie qu'Ollama tourne bien (il démarre généralement automatiquement) :
   ```bash
   ollama list
   ```
   Tu dois voir `llama3` dans la liste.
4. Ollama écoute par défaut sur `http://localhost:11434` — c'est cette adresse que `holaaa.py` appelle. Pas besoin de la changer si tout est en local.

> ⚠️ Le premier lancement peut être lent car le modèle se télécharge (plusieurs Go).

---

### Étape 2 — Installer et configurer WAMP (MySQL)

1. Télécharge et installe WAMP : https://www.wampserver.com/
2. Démarre WAMP (l'icône doit devenir verte = tous les services actifs).
3. Ouvre **phpMyAdmin** (clic sur l'icône WAMP → phpMyAdmin, ou va sur `http://localhost/phpmyadmin`).
4. Va dans l'onglet **SQL** et colle le contenu du fichier `database_setup.sql` (fourni dans ce projet), puis clique **Exécuter**.

   Cela crée :
   - la base `testcase_validator`
   - la table `history` (qui stocke l'historique des générations)

5. Si ton utilisateur `root` MySQL a un mot de passe (par défaut WAMP n'en a pas), ouvre `backend/appp.py` et modifie cette ligne :
   ```python
   DB_PASSWORD = ""   # mets ton mot de passe ici si besoin
   ```

---

### Étape 3 — Installer et lancer le backend (Flask)

1. Ouvre un terminal dans le dossier `backend/`
2. (Recommandé) Crée un environnement virtuel Python :
   ```bash
   python -m venv venv
   ```
   Active-le :
   - Windows : `venv\Scripts\activate`
   - Mac/Linux : `source venv/bin/activate`
3. Installe les dépendances :
   ```bash
   pip install -r requirements.txt
   ```
4. Lance le serveur :
   ```bash
   python appp.py
   ```
5. Tu dois voir un message du type :
   ```
   * Running on http://127.0.0.1:5000
   ```
   Laisse ce terminal ouvert — c'est le serveur backend qui doit rester actif.

---

### Étape 4 — Installer et lancer le frontend (React)

1. Ouvre un **nouveau** terminal (laisse le backend tourner dans l'autre) dans le dossier `frontend/`
2. Installe les dépendances :
   ```bash
   npm install
   ```
3. Lance l'interface :
   ```bash
   npm run dev
   ```
4. Le terminal affiche une adresse du type :
   ```
   ➜  Local:   http://localhost:5173/
   ```
5. Ouvre cette adresse dans ton navigateur (Chrome, Firefox, Edge...).

---

## 4. Ordre de démarrage (à chaque utilisation)

Pour utiliser l'application au quotidien, il faut démarrer **dans cet ordre** :

1. **WAMP** (icône verte = MySQL actif)
2. **Ollama** (tourne en arrière-plan automatiquement après installation — sinon : `ollama serve`)
3. **Backend** : terminal dans `backend/` → `python appp.py`
4. **Frontend** : terminal dans `frontend/` → `npm run dev`
5. Ouvrir `http://localhost:5173` dans le navigateur

---

## 5. Utilisation de l'application

1. Sur l'interface, clique sur **Upload** et sélectionne un document de processus (PDF, DOCX, TXT ou MD).
2. Clique sur **Générer** — le LLM (Ollama/llama3) analyse le document et produit :
   - des scénarios "chemin nominal BPMN" (cas passants)
   - des scénarios de mutation (cas non-passants, simulant des erreurs sur des artefacts spécifiques)
3. Les résultats s'affichent dans l'interface : tu peux les consulter, les éditer, les supprimer.
4. Chaque génération est sauvegardée :
   - en fichiers `.yaml` dans `backend/output/`
   - dans l'historique MySQL (visible dans la barre latérale de l'interface)
5. Tu peux télécharger un scénario individuel (`.yaml`) ou tous les scénarios d'un coup (`.zip`) via les boutons dédiés.

---

## 6. Dépannage (erreurs fréquentes)

| Problème | Cause probable | Solution |
|----------|-----------------|----------|
| `Connection refused` sur le frontend | Le backend Flask n'est pas lancé | Vérifie que `python appp.py` tourne bien sur le port 5000 |
| Erreur MySQL au démarrage du backend | WAMP n'est pas démarré, ou la base n'existe pas | Démarre WAMP et exécute `database_setup.sql` |
| `Unexpected Ollama response` | Ollama n'est pas lancé, ou le modèle `llama3` n'est pas installé | `ollama pull llama3`, vérifier qu'Ollama tourne |
| Génération très lente | Normal pour un LLM local sur CPU | Privilégier une machine avec GPU si possible, ou patienter |
| Le frontend affiche une page blanche | Erreur dans `npm install` ou fichier manquant | Vérifie qu'il n'y a pas d'erreur dans le terminal `npm run dev` |

---

## 7. Notes techniques importantes

- Le backend appelle Ollama en local (`http://localhost:11434`) — **aucune clé API externe n'est nécessaire**, tout tourne sur la machine.
- Le fichier `appp.jsx` doit être nommé exactement `Appp.jsx` dans `frontend/src/` (avec un "A" majuscule), car c'est ainsi qu'il est importé dans `main.jsx`. C'est déjà fait dans cette structure de projet.
- Le fichier `App.css` est présent mais n'est actuellement importé par aucun composant — il peut être ignoré ou supprimé sans impact.
- Les identifiants MySQL (`DB_USER`, `DB_PASSWORD`) sont en dur dans `appp.py` — à adapter selon ta config WAMP si tu as mis un mot de passe sur `root`.

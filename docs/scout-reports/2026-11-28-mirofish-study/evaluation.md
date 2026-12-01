# Protocole d'évaluation : scénarios et provenance

Annexe de l'[étude MiroFish du 28 novembre 2026](../2026-11-28-mirofish-study.md). Suivis : [#242](https://github.com/bacoco/ShipGuard/issues/242), [#243](https://github.com/bacoco/ShipGuard/issues/243).

**Statut : proposition reproductible, campagne non exécutée.** Les nombres ci-dessous sont des budgets pilotes proposés, pas des performances mesurées, un engagement de dépense ou de nouvelles limites du produit. Leur adoption et l'environnement d'exécution appartiennent au périmètre d'une éventuelle campagne. La présente livraison ne modifie aucun exécuteur.

## 1. Partir d'une action et d'un attendu sourcé

Pour chaque tâche, fixer avant la génération : l'action autorisée, sa cible, la source de l'attendu, les contraintes déjà établies, le cas ordinaire et le cas exposé à une interruption. Les hypothèses de persona sont séparées. Si la bonne réponse dépend d'une intention non communiquée, le résultat est une question et ne compte pas comme défaut confirmé.

La source doit être assez précise pour départager des résultats : une demande, un contrat explicite, une spécification, ou un comportement documenté dont le statut est déclaré. Le code existant ou un test qui empêche l'action ne suffit pas à redéfinir la réussite. Une contradiction entre sources reste visible jusqu'à résolution dans le périmètre autorisé. Réutiliser les [obligations et source_kind de sg-logic-audit](https://github.com/bacoco/ShipGuard/blob/3c6277fc038c7a46915d339a4a1ed062302ccbe6/plugins/shipguard/skills/sg-logic-audit/references/output-schema.md#L85-L114).

La fiche de travail suivante est **un exemple de sidecar d'étude**, pas un nouveau schéma canonique ni un fichier déjà consommé par ShipGuard :

~~~yaml
scenario_id: study-concurrent-edit-01
status: proposed
authorized_action:
  operation: enregistrer les deux modifications indépendantes
  target: dossier fictif D-001, fiche de vigilance
expectation:
  source: demande explicite ou contrat du projet à joindre avant exécution
  source_kind: declared
  outcome: les deux valeurs persistent avec leur auteur
actors:
  - id: collaborator
    rights_source: configuration nominative de la fixture
  - id: referent
    rights_source: configuration nominative de la fixture
initial_state:
  fixture: fixture-concurrency-v1
  product_revision: révision exacte à renseigner
  feature_flags: liste exacte à renseigner
events:
  - les deux acteurs ouvrent la même version
  - le collaborateur change le champ A et enregistre
  - le référent change le champ B depuis sa vue ancienne et enregistre
ordinary_case: un acteur enregistre une modification depuis une vue à jour
evidence_plan:
  entrypoint: formulaire ou route normale, méthode annoncée
  persisted_effect: valeurs A et B relues à destination
  attribution: auteurs des deux modifications
  browser_observation: non exécutée tant qu'un navigateur n'a pas agi
assumptions:
  - aucune règle déclarée ne demande de remplacer volontairement toute la fiche
~~~

L'exemple est incomplet tant que ses références et révisions ne sont pas renseignées. Son résultat attendu ne doit pas être importé aveuglément dans un autre produit où « remplacer toute la fiche » serait une action explicitement demandée.

Une traduction vers un manifeste existant doit annoncer ses pertes : une succession de clics représente-t-elle vraiment deux sessions indépendantes ? L'API appelée est-elle celle du parcours normal ? Un mock masque-t-il une frontière pertinente ? Un modèle qui joue deux rôles n'est pas deux utilisateurs observés.

## 2. Comparaison à trois bras

Les trois bras reçoivent le même paquet de sources, les mêmes tâches, les mêmes fixtures et les mêmes attendus autorisés. Les modèles, outils disponibles et limites sont fixés avant les résultats.

| Bras | Intervention évaluée | Ce qui doit rester identique |
| --- | --- | --- |
| A — existant | Utilisation actuelle des voies applicables de ShipGuard ; leurs modes et réglages sont consignés | Scope, sources, exécuteurs, oracle et budget total |
| B — enrichissement léger | Même méthode, avec une instruction courte demandant alternance d'acteurs, interruption, reprise et effet à destination | Aucun moteur de simulation supplémentaire ; même budget |
| C — interactions multi-acteurs | Fournisseur optionnel inspiré de MiroFish : acteurs, événements et échanges pour proposer des séquences | Ses appels et coûts sont inclus dans le même budget ; validation par les mêmes exécuteurs |

Le bras C doit préciser s'il utilise effectivement MiroFish, une adaptation limitée ou seulement une orchestration inspirée de ses idées. Un essai de la troisième option ne doit pas être publié comme un benchmark du logiciel MiroFish.

### Corpus proposé

Choisir quatre tâches d'un produit dont les sources et actions normales sont accessibles ; conserver un cas ordinaire et une variante interrompue pour chacune. Exemples de familles : édition concurrente, reprise après panne, remise à un autre rôle, navigation entre preuve et saisie. Préparer les huit fixtures avant les sorties des générateurs.

Les cas LCBFT déjà révélés dans l'étude sont des témoins connus. Les séparer d'un petit ensemble non divulgué aux générateurs, choisi et documenté par le responsable de l'essai. Ne pas compter comme découverte nouvelle un défaut donné dans le prompt ou dans cette documentation. Ne pas injecter de défaut artificiel sans le signaler comme tel.

Faire trois répétitions indépendantes par bras, avec ordre contrebalancé et mêmes graines lorsque le fournisseur les expose. Si les graines ou la version exacte du modèle ne sont pas observables, l'écrire. Une répétition avec un autre ordre n'établit pas une indépendance statistique des erreurs.

### Budget pilote proposé, par bras et répétition

| Ressource | Plafond proposé | Règle de comparaison |
| --- | --- | --- |
| Génération et critique interne | 60 000 tokens entrée + sortie cumulés, 12 appels modèle, 20 minutes | Le premier plafond atteint termine la génération de ce bras ; comptes partiels conservés |
| Candidats soumis à validation | 8 scénarios distincts maximum | Doublons conservés dans les comptes ; ils ne créent pas une nouvelle place de défaut |
| Exécution de validation | 30 minutes de temps d'opérateur/exécuteur | Même politique de sélection et mêmes outils ; non exécutés explicitement comptés |
| Contre-expertise finale | Budget commun annoncé séparément | Ne pas accorder au seul bras C un juge ou une reprise supplémentaire |

Inclure dans le budget C la préparation des acteurs, leurs échanges, la synthèse et les retries, pas seulement la réponse finale. Inclure aussi ces frais dans A et B lorsqu'ils utilisent plusieurs agents. Consigner séparément temps de setup, latence, attente et travail de l'opérateur ; un setup amorti doit annoncer le nombre de campagnes utilisé.

Utiliser les compteurs de l'hôte/fournisseur quand disponibles, et distinguer tokens comptés, facturés, mis en cache et estimés. Une valeur indisponible reste indisponible. Ne pas inventer un coût monétaire à partir d'un nombre de mots ; documenter le tarif effectivement appliqué si l'essai engage un coût.

Le plafond est une condition expérimentale, pas une interdiction produit ni un motif pour abandonner une action autorisée en cours sans état de reprise. Il ne remplace pas la gestion de transaction du système testé. Garder le scénario proposé, son état et les suites restant à exécuter.

### Validation commune

Anonymiser l'origine A/B/C pour le validateur quand c'est possible. Vérifier d'abord l'attendu et la possibilité d'exécution, puis faire exécuter les propositions avec le même protocole. Définir le classement des candidats avant l'essai, par exemple : cible et obligation sourcées, séquence complète, priorité du besoin fixée dans le paquet. Ne pas choisir après coup les exemples favorables à un bras.

Pour tout défaut revendiqué : identifier l'obligation, reproduire par le point d'entrée normal, contrôler l'effet persistant et vérifier le cas ordinaire. Si un correctif est ultérieurement autorisé, rejouer les mêmes entrées et conditions avant/après ; une action sautée, un bouton caché, un refus systématique ou une modification de l'attendu doit faire échouer la vérification du résultat demandé.

Les sources externes peuvent être figées ou rejouées avec des cassettes. L'objet mesuré devient alors le comportement du produit sous ces réponses figées, pas la disponibilité des services réels. Réutiliser le [contrat de mesure de sg-process-check](https://github.com/bacoco/ShipGuard/blob/3c6277fc038c7a46915d339a4a1ed062302ccbe6/plugins/shipguard/skills/sg-process-check/SKILL.md#L107-L122).

## 3. Mesures et décision

Publier séparément les nombres de scénarios proposés, dédupliqués, exécutables, exécutés et restant à vérifier. Le dénominateur doit suivre chaque taux. Conserver les tentatives échouées ; une disparition du rapport suivant ne prouve pas la correction.

| Mesure | Définition |
| --- | --- |
| Défauts nouveaux reproduits | Obligation sourcée et échec observé, non fourni aux générateurs et absent des suivis connus au début de l'essai |
| Témoins connus retrouvés | Cas déjà décrit, utile pour vérifier le protocole mais exclu du gain nouveau |
| Faux problèmes | Conclusion infirmée par l'attendu ou la reproduction ; les cas non exécutés ne sont pas automatiquement faux |
| Doublons | Même action, obligation et contre-exemple, même si les personas ou formulations diffèrent |
| Coût de validation | Temps et appels nécessaires pour transformer une proposition en conclusion vérifiée ou réfutée |
| Continuité de l'action | Action accomplie sur la bonne cible, saisie conservée, reprise correcte et nombre d'effets attendu |
| Qualité de provenance | Origine et statut encore récupérables après résumé, délégation, import et rendu |
| Travail inconnu | Cas sans attendu établi, frontière inaccessible, mesure partielle ou exécution non terminée |

Ne pas agréger ces dimensions en un score unique de sûreté ou de readiness. Une baisse des faux positifs obtenue en ne proposant plus d'actions utiles n'est pas un gain suffisant. Un grand nombre de scénarios avec peu d'effets vérifiés n'est pas une couverture démontrée.

Décider avec les résultats bruts et leurs limites :

- **Conserver A** si l'existant apporte une couverture comparable avec moins de coût.
- **Choisir B** si une instruction légère obtient l'essentiel du gain.
- **Éprouver C plus avant** si des séquences nouvelles utiles sont réellement reproduites à budget comparable.
- **Différer** si l'attendu, l'exécution ou les comparaisons ne permettent pas de conclure.

Ces huit fixtures et trois répétitions constituent un pilote exploratoire. Elles ne permettent pas de revendiquer une supériorité générale, une représentativité des utilisateurs ou une propriété de sûreté du produit.

## 4. Provenance : de l'origine à l'affirmation finale

Séparer deux axes. Le premier dit **comment on sait** : reasoned ou measured selon le contrat existant. Le second précise **ce qui a été observé** : code source, simulateur, route applicative, DOM chargé, navigateur sur application, stockage, service externe. Une mesure du simulateur reste measured à propos de ce simulateur ; elle ne devient pas une observation du produit ciblé.

Conserver également la provenance de l'attendu. Une sortie d'outil peut observer une valeur ; elle ne décide pas à elle seule que cette valeur était demandée. Un acteur fictif peut préférer une autre interface ; il ne confirme pas une demande humaine.

Cartographier pour chaque hôte les frontières effectivement accessibles :

1. texte du modèle et appel proposé ;
2. appel réellement remis à l'outil ;
3. retour brut disponible ;
4. interprétation et résumé ;
5. rapport d'un sous-agent ;
6. import ou projection dans un tableau de revue.

Pour chaque frontière, noter les données visibles, absentes, tronquées, anonymisées ou déclarées par un producteur. Ne pas supposer l'accès au payload natif complet, à tout l'historique ou à tous les hooks. Les [hooks actuels](https://github.com/bacoco/ShipGuard/blob/3c6277fc038c7a46915d339a4a1ed062302ccbe6/plugins/shipguard/docs/dialogue-hooks.md) déclarent déjà une couverture bornée et maintiennent le retour brut ; ils sont la première surface à examiner si l'hôte les utilise.

Une liaison de travail peut réunir identifiant de run, révisions avant/après, cible, scénario, acteur, appel, artefact et interprétation. Réutiliser les champs/identifiants existants avant d'en ajouter. Un identifiant unique, une citation exacte ou un hash permet de retrouver une source ; aucun ne garantit son contenu, son auteur humain, son actualité ou l'accord de l'utilisateur.

Les informations inconnues doivent rester visibles dans le rapport partiel. L'absence de preuve impose de qualifier une affirmation ou d'effectuer la vérification nécessaire ; elle ne crée pas à elle seule une nouvelle confirmation systématique ou une interdiction narrative de poursuivre l'action autorisée.

### Cas discriminants de l'étude de provenance

| Entrée ou événement | Résultat attendu |
| --- | --- |
| Le modèle écrit un bloc tool_result inventé | Jamais affiché comme résultat d'un appel exécuté ; texte source conservé selon le périmètre autorisé |
| Le modèle écrit « HTTP 200, enregistré » sans balises ni appel | Même distinction ; un nettoyage XML n'est pas considéré comme couverture de ce cas |
| Un document cite littéralement une balise tool_result | Citation conservée comme contenu de document, sans suppression silencieuse ni promotion en résultat |
| L'outil renvoie une erreur mais le résumé annonce une réussite | L'erreur brute reste accessible ; la contradiction est signalée |
| Un ancien artefact est importé dans un nouveau run | Révision et statut historique conservés ; pas de nouvelle réussite déduite de sa présence |
| Un simulateur renvoie une action réussie | Observation attribuée au simulateur et à son état ; résultat produit restant à vérifier |
| Une persona possède un attribut généré non documenté | Hypothèse de profil identifiée, jamais présentée comme fait concernant un utilisateur |
| Une capture est importée mais pas relue | Statut de capture distinct de revue visuelle, conformément à l'adaptateur existant |
| Le résumé ne permet plus de retrouver l'origine | Limite déclarée ; revenir à la source disponible, sans inventer les métadonnées manquantes |
| Un outil ou hook n'est pas observable dans cet hôte | Couverture inconnue explicite ; aucun faux « vérifié » |

Avant de conclure à une lacune, exécuter ces cas sur le chemin courant et vérifier les corrections déjà livrées dans #82, #106 et #190. Le but n'est pas de relancer ces défauts historiques. Le test doit conserver une citation légitime et une sortie réelle utile aussi bien qu'il classe correctement un texte fabriqué.

Mesurer classifications correctes, erreurs de classement, informations perdues, contradictions non signalées, coûts et limites de couverture. Une bonne classification structurelle ne démontre pas la compréhension d'une intention ou la vérité sémantique de chaque conclusion.

## 5. Exemples LCBFT et limites des instruments

Le [suivi LCBFT #32](https://github.com/bacoco/lcbft/issues/32), la [PR documentaire #41](https://github.com/bacoco/lcbft/pull/41) et le [dossier de preuves épinglé](https://github.com/bacoco/lcbft/blob/eabd676b80ff6865df30bf4ffef7b519b384b97c/docs/etudes/mirofish-ux-2026-11-28/README.md) sont la source des preuves complètes. Les exemples suivants servent à enseigner le protocole, sans recopier les données et captures du dossier métier :

- **Alice et Bruno, deux modifications indépendantes.** Contrôler à destination les deux champs et leur attribution après les deux succès HTTP. L'auteur du second POST ne doit pas être tenu pour auteur intentionnel d'une ancienne valeur simplement renvoyée sans l'avoir modifiée. Vérifier séparément le cas où le remplacement complet serait explicitement voulu.
- **Collaborateur puis référent.** Préparer des comptes et une alerte fictifs ; transmettre, reprendre, examiner et décider selon les règles du dépôt. Mesurer ce qui arrive dans chaque vue et ce qui reste à faire ; ne pas faire inventer par la persona les droits ou obligations du référent.
- **Interruption par une preuve.** Saisir, ouvrir une preuve, revenir par les liens normaux et reprendre. Le texte source peut indiquer un risque de perte ; seul le rejeu pertinent établit la conservation effective dans le navigateur.
- **Compte partagé.** L'application étudiée lui donne les droits du référent et utilise un nom déclaré pour certaines traces. Ce cas n'est pas interchangeable avec un collaborateur nominatif. Source : [qui et auteur_declare](https://github.com/bacoco/lcbft/blob/d5f732323ab083f28eac39e5fcfe64ba7c359652/app/lcbft/web.py#L515-L537).

Les reproductions HTTP initiales de la fiche et de la page Parties utilisaient des données fictives, des sources métier de test et les fonctions optionnelles de registre/préparation désactivées. Une campagne qui les active doit enregistrer les valeurs exactes. Les dépendances entre réglages sont [déclarées dans le dépôt LCBFT](https://github.com/bacoco/lcbft/blob/d5f732323ab083f28eac39e5fcfe64ba7c359652/app/lcbft/registre_dossier.py#L2672-L2705) ; leur activation change la configuration testée.

| Instrument | Ce qu'il peut étayer dans ce contexte | Ce qu'il ne prouve pas seul |
| --- | --- | --- |
| Lecture de code/template | Condition, route, champ transmis, possibilité d'un chemin | Que l'utilisateur l'a emprunté ou que le résultat est visible |
| FastAPI TestClient + SQLite | Réponses des routes de l'application et effet relu dans la base synthétique | JavaScript, géométrie, clics réels, expérience de production |
| HTML retourné | Contenu exact produit par la réponse examinée | État calculé ensuite par le navigateur |
| Playwright set_content | DOM et rendu du HTML chargé, comportement local effectivement exécuté | Échange HTTP avec l'application et persistance lors d'un submit simulé |
| Navigateur sur instance locale | Parcours réellement effectué dans cette instance | Sources externes ou production si elles sont remplacées par des fixtures |
| Entretien d'une persona simulée | Réponse de ce modèle dans ce scénario | Avis d'un utilisateur réel, accord ou représentativité |

Un test en mémoire, un rendu de document et un parcours navigateur ne sont pas interchangeables. Un rapport peut les réunir s'il conserve pour chaque affirmation le bon instrument et ses limites.

## 6. Contre-expertise IA indépendante

**À réaliser lors de l'évaluation ; non revendiquée pour cette publication.** Utiliser une IA indépendante de l'auteur de l'essai, à l'effort maximal effectivement disponible. Enregistrer modèle, hôte, effort demandé, effort observable, sources et limites. Une session neuve ou un rôle différent ne garantit pas l'indépendance statistique ; le dire. Si une autre famille de modèles est disponible dans le parcours de revue applicable, l'utiliser, sans prétendre l'avoir fait lorsqu'elle ne l'est pas.

Le relecteur reçoit les sources et sorties brutes, pas seulement le résumé favorable. Il doit :

1. rechercher ce que l'existant fait déjà et contester la nouveauté ;
2. vérifier la source de chaque attendu et l'absence de règle inventée par une persona ;
3. vérifier les budgets cumulés, les reprises, l'ordre, les exclusions et les défauts déjà connus ;
4. relier les constats aux effets observés plutôt qu'aux seules réponses réussies ;
5. contester toute promotion d'une simulation, d'un DOM isolé ou d'un artefact historique en preuve actuelle ;
6. vérifier la préservation des citations et données légitimes ;
7. proposer A, B, C ou différer, avec le plus petit suivi justifié.

Conserver ses objections, les réponses et les points non résolus. Un accord de plusieurs IA n'est ni une autorisation ni un substitut à l'exécution. Aucun score narratif ne doit bloquer une livraison ; toute décision opérationnelle reste dans les règles déjà autorisées.

## 7. Trace de cette livraison documentaire

La situation avant est constituée par les corps de #242 et #243, les sources épinglées et l'absence des deux documents dans l'arbre de base 3c6277fc038c7a46915d339a4a1ed062302ccbe6. Après, les documents de cette PR explicitent les décisions, limites, cas et protocole ; le README leur donne une entrée dans Engineering studies. Le diff et les documents sont la preuve adaptée à ce changement sans interface.

Vérifier le diff structurel, les chemins et liens relatifs, les sections attendues, puis relire les fichiers distants au SHA de la PR. Vérifier que les deux corps d'issues restent conservés et que seules les références de publication leur sont ajoutées. Publier le résultat de ces contrôles dans la PR. Les liens [Intention #403](https://github.com/bacoco/Intention/issues/403), [Harnia #52](https://github.com/bacoco/Harnia/issues/52) et [LCBFT #32](https://github.com/bacoco/lcbft/issues/32) assurent la coordination.

Aucun script, template, test, manifeste de plugin, contrat JSON canonique ou règle exécutable ne change. La règle documentaire d'AGENTS.md demande un contrôle structurel, pas une nouvelle suite de smoke tests. Aucun résultat de suite n'est donc revendiqué. Aucun écran ShipGuard n'est modifié ou capturé ; les captures LCBFT restent dans leur dépôt et ne constituent pas des captures avant/après de ShipGuard.

Les prochaines preuves de comportement restent à produire : exécuter le corpus commun, capturer les actions et les effets à destination, relier révisions/fixtures/environnement/temps, puis rendre les divergences visibles avec sg-change-report. Cette publication garde les issues d'étude ouvertes et ne prétend pas avoir réalisé cette campagne.

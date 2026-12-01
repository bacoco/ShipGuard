# MiroFish : scénarios multi-acteurs et provenance des preuves

Date : 28 novembre 2026. Suivis : [#242](https://github.com/bacoco/ShipGuard/issues/242) et [#243](https://github.com/bacoco/ShipGuard/issues/243).

**Recommandation provisoire : éprouver un fournisseur optionnel de scénarios avant toute intégration de MiroFish.** ShipGuard dispose déjà des voies pour examiner une obligation, comparer un comportement, exécuter un parcours et présenter ses preuves. L'apport à mesurer concerne la découverte de séquences entre plusieurs acteurs et la continuité de leur provenance. Aucun gain de détection, de temps ou de coût n'est établi.

L'étude comprend ce document et le [protocole d'évaluation et de traçabilité](2026-11-28-mirofish-study/evaluation.md). Elle conserve l'analyse liée aux deux issues, les capacités déjà présentes, les hypothèses d'extension, des enseignements LCBFT et une comparaison à trois bras. Elle n'implémente aucun fournisseur, hook, format canonique ou règle de livraison.

## 1. Demande, sources et portée

L'action autorisée pour cette livraison est de publier cette analyse dans les dépôts concernés, sous forme de documentation et de suivis, sans correction produit ni fusion. La réussite attendue est une étude versionnée, consultable depuis les issues et une PR documentaire, avec ses limites et son travail restant. Le texte original de cette demande n'est pas une autorisation d'exécuter la future campagne ni de reprendre du code tiers.

Révisions de travail :

| Dépôt | Révision | Usage dans l'étude |
| --- | --- | --- |
| ShipGuard | [3c6277fc038c7a46915d339a4a1ed062302ccbe6](https://github.com/bacoco/ShipGuard/tree/3c6277fc038c7a46915d339a4a1ed062302ccbe6) | Main relu directement sur GitHub avant préparation de la branche |
| MiroFish | [7657031ac01184afe2cb220f5ee3545573b5e843](https://github.com/666ghj/MiroFish/tree/7657031ac01184afe2cb220f5ee3545573b5e843) | Comparaison de mécanismes, sans installation ni exécution |
| LCBFT | [d5f732323ab083f28eac39e5fcfe64ba7c359652](https://github.com/bacoco/lcbft/tree/d5f732323ab083f28eac39e5fcfe64ba7c359652) | Exemples du parcours de vigilance étudié séparément |

Les lectures de code établissent les chemins décrits, pas leur qualité en production. Les instructions des skills établissent un contrat d'usage, pas la preuve qu'un agent l'a suivi. Aucun code ShipGuard ou MiroFish n'a été exécuté pour cette comparaison. Les mesures HTTP de LCBFT sont attribuées à cette application et à sa fixture synthétique ; elles ne démontrent pas l'efficacité d'un générateur MiroFish.

Les [consignes ShipGuard](https://github.com/bacoco/ShipGuard/blob/3c6277fc038c7a46915d339a4a1ed062302ccbe6/AGENTS.md) et [#223](https://github.com/bacoco/ShipGuard/issues/223) fixent la priorité : faire réussir l'action autorisée sur la bonne cible, dans le cas signalé et le cas ordinaire. Une persona générée, une réaction simulée ou un accord entre agents reste une hypothèse. Ces éléments ne créent aucune obligation métier, permission, confirmation humaine ou interdiction de livraison.

## 2. Ce que MiroFish apporte réellement

### Profils reliés à des sources, puis comportements simulés

Le générateur amont produit des profils OASIS comprenant notamment une persona et des caractéristiques de profil ; il conserve des identifiants d'entité source. Ce lien aide à retracer la construction d'un acteur. Il ne prouve pas que chaque trait généré est documenté, qu'un individu réel agirait ainsi ou qu'une population est représentée. Pour un produit, les dimensions utiles seraient d'abord le rôle autorisé, la tâche, les connaissances accessibles et les interruptions possibles. Des attributs psychologiques ou démographiques inventés ne doivent pas déterminer les attendus.

Le moteur examiné expose principalement des actions Twitter et Reddit : publier, commenter, réagir, suivre, chercher ou ne rien faire. Il ne constitue pas, tel quel, un exécuteur des formulaires, APIs, transactions et files de travail d'un produit. Passer d'un échange simulé à un test exige une traduction vers des actions réalisables, une fixture, une cible et un effet vérifiable.

Sources amont : [profils et lien d'entité](https://github.com/666ghj/MiroFish/blob/7657031ac01184afe2cb220f5ee3545573b5e843/backend/app/services/oasis_profile_generator.py#L79-L107), [actions du moteur](https://github.com/666ghj/MiroFish/blob/7657031ac01184afe2cb220f5ee3545573b5e843/backend/scripts/run_parallel_simulation.py#L177-L201).

L'hypothèse transférable est limitée : plusieurs acteurs poursuivant des objectifs distincts peuvent proposer des séquences que trois entrées isolées auraient moins de chances de faire émerger. Exemples : un référent intervient pendant une saisie, un résultat tardif arrive après reprise, un utilisateur poursuit son travail après une transmission. La multiplication d'agents peut aussi produire davantage de récits, de doublons et d'attentes inventées. La comparaison doit mesurer ces deux effets.

### Nettoyage de résultats d'outils fabriqués

Dans [ReportAgent._strip_fake_tool_results](https://github.com/666ghj/MiroFish/blob/7657031ac01184afe2cb220f5ee3545573b5e843/backend/app/services/report_agent.py#L1143-L1174), le texte généré est nettoyé des blocs ressemblant à des résultats d'outils avant son ajout à l'historique. Le [chemin d'exécution](https://github.com/666ghj/MiroFish/blob/7657031ac01184afe2cb220f5ee3545573b5e843/backend/app/services/report_agent.py#L1474-L1509) appelle l'outil, journalise son résultat, puis injecte séparément ce résultat dans un message de contexte.

Ce mécanisme traite un risque concret : un modèle émet un appel puis écrit lui-même ce qu'il présente comme son résultat. Il ne vérifie ni la vérité d'une affirmation libre, ni la pertinence de l'outil, ni la justesse du rapport. Il ne crée pas une preuve infalsifiable. Dans le chemin cité, l'observation est réinjectée dans un message de rôle user ; il ne faut pas décrire cette implémentation comme une garantie universelle de rôles natifs d'outils.

Pour ShipGuard, le principe à évaluer est de conserver l'origine et le canal observés, puis de rendre explicite toute interprétation. Reprendre aveuglément un nettoyage de balises pourrait détruire une citation légitime. Les retours bruts et documents sources doivent rester intacts ; les exclusions ou reclassements appartiennent à une vue dérivée traçable.

### Mémoire et perte possible de contexte d'origine

Le [producteur de mémoire](https://github.com/666ghj/MiroFish/blob/7657031ac01184afe2cb220f5ee3545573b5e843/backend/app/services/zep_graph_memory_updater.py#L490-L517) envoie des métadonnées comprenant source=mirofish_simulation, identifiant de simulation, plateforme et tours. C'est un point utile à reprendre conceptuellement : un événement produit par un simulateur conserve cette origine.

Le [chemin search_graph examiné](https://github.com/666ghj/MiroFish/blob/7657031ac01184afe2cb220f5ee3545573b5e843/backend/app/services/zep_tools.py#L496-L534) projette cependant des faits, arêtes et nœuds sans reporter ces métadonnées d'épisode. Cette lecture établit une limite de cette projection ; elle ne prouve pas une perte dans tous les chemins du produit. La provenance doit être suivie jusqu'au consommateur final, pas seulement écrite à l'entrée.

## 3. Réutiliser les capacités de ShipGuard

| Surface actuelle | Ce que la source établit | Limite à conserver | Extension éventuelle |
| --- | --- | --- | --- |
| sg-process-check | Modes reason, hybrid et execute ; étiquette reasoned/measured ; mêmes entrées avant/après ; cassettes pour limiter le bruit | Le défaut est raisonné ; un delta inchangé peut conserver une erreur ancienne | Lui fournir des séquences multi-acteurs exécutables, sans changer son oracle comparatif |
| sg-logic-audit | Obligations sourcées et contre-exemples ; les obligations supposées vont dans les questions | Une inférence d'agent n'est pas un contrat métier | Examiner les invariants de persistance, reprise, attribution et cible des scénarios |
| sg-visual-run / revue | Voie existante d'exécution et de revue des parcours visuels | Une capture ou une assertion technique n'équivaut pas à toute l'expérience utilisateur | Réutiliser les manifestes et joindre les effets persistés utiles |
| sg-change-report | Rapport durable, captures ou documents/commandes avant/après, révisions et conditions comparables | Un rapport incomplet reste incomplet | Relier scénario, action, résultat et limites dans la preuve existante |
| Adaptateur E2E | Rapport source conservé avec SHA-256 ; capture importée étiquetée captured-not-reviewed ; ship_ready=false | L'empreinte identifie des octets, pas leur vérité ni leur autorité | Étendre la traçabilité uniquement là où un cas montre un manque |
| Hooks de dialogue optionnels | Origines déclarées, extraits exacts, états unknown/unavailable, résultats bruts conservés | Couverture bornée par l'hôte et les passages reçus ; validation structurelle différente de vérité sémantique | Évaluer le passage des informations utiles aux frontières déjà couvertes |

Sources : [sg-process-check](https://github.com/bacoco/ShipGuard/blob/3c6277fc038c7a46915d339a4a1ed062302ccbe6/plugins/shipguard/skills/sg-process-check/SKILL.md#L12-L29), [entrées et mesures](https://github.com/bacoco/ShipGuard/blob/3c6277fc038c7a46915d339a4a1ed062302ccbe6/plugins/shipguard/skills/sg-process-check/SKILL.md#L83-L122), [contrat logique](https://github.com/bacoco/ShipGuard/blob/3c6277fc038c7a46915d339a4a1ed062302ccbe6/plugins/shipguard/skills/sg-logic-audit/references/output-schema.md#L85-L114), [adaptateur E2E](https://github.com/bacoco/ShipGuard/blob/3c6277fc038c7a46915d339a4a1ed062302ccbe6/plugins/shipguard/adapters/e2e/adapter.mjs#L32-L63), [rapport de changement](https://github.com/bacoco/ShipGuard/blob/3c6277fc038c7a46915d339a4a1ed062302ccbe6/plugins/shipguard/skills/sg-change-report/SKILL.md), [hooks et couverture](https://github.com/bacoco/ShipGuard/blob/3c6277fc038c7a46915d339a4a1ed062302ccbe6/plugins/shipguard/docs/dialogue-hooks.md).

L'adaptateur cité vise son format E2E déclaré ; il n'accepte pas automatiquement une sortie arbitraire de MiroFish. La table compare des points de réutilisation, sans prétendre qu'un raccord existe déjà.

### Travaux antérieurs relus

- [#82](https://github.com/bacoco/ShipGuard/issues/82) est fermée avec le motif not_planned pour le suivi restant. Son corps indique les reçus de run livrés ; le [sg-ship actuel](https://github.com/bacoco/ShipGuard/blob/3c6277fc038c7a46915d339a4a1ed062302ccbe6/plugins/shipguard/skills/sg-ship/SKILL.md#L84-L102) initialise les voies à pending, passe par running et réserve ran à un résultat produit/lisible. Ne pas reproposer cette correction comme absente.
- [#106](https://github.com/bacoco/ShipGuard/issues/106) est fermée completed. La documentation actuelle des hooks distingue origine déclarée, passage admissible, incertitude et limite de couverture. Les modèles peuvent toujours mal interpréter un passage ; cette limite n'établit pas un défaut nouveau.
- [#190](https://github.com/bacoco/ShipGuard/issues/190) est fermée completed, avec livraison rapportée dans #209. Le [constructeur courant](https://github.com/bacoco/ShipGuard/blob/3c6277fc038c7a46915d339a4a1ed062302ccbe6/plugins/shipguard/skills/sg-visual-review/build-review.mjs#L1310-L1325) marque historique un crawl antérieur lorsque le run courant n'a pas exécuté cette voie. Ne pas annoncer que l'ancien cas subsiste.
- [#223](https://github.com/bacoco/ShipGuard/issues/223) est fermée completed. La priorité action/cible/résultat est reprise dans AGENTS.md ; elle s'applique à cette étude et aux éventuels scénarios.

Aucune de ces fermetures ne prouve une couverture universelle. Inversement, aucun défaut de ces contrôles n'a été reproduit dans ShipGuard pendant cette étude. Un nouveau suivi devrait identifier la frontière précise encore défaillante et son contre-exemple.

## 4. Extension minimale à éprouver

Conserver l'orchestration existante et proposer une entrée de scénarios en amont. Chaque proposition relierait :

1. l'action déjà autorisée, sa cible et la source de son attendu ;
2. les acteurs et leurs droits réellement nécessaires ;
3. l'état initial, les événements et les interruptions ;
4. le chemin normal d'exécution et l'effet à destination ;
5. les hypothèses restant ouvertes et les preuves requises.

Le générateur peut proposer des alternances et des questions. Il ne décide ni du droit d'agir, ni du résultat métier correct. Un scénario dont l'attendu dépend d'une préférence inventée reste une question ; il ne devient pas un bug confirmé.

Le plus petit essai utile est une consigne enrichie branchée sur les formats existants. Le bras multi-acteurs n'est justifié que s'il ajoute des défauts nouveaux reproduits, des parcours mieux couverts ou un gain de temps à budget comparable. Une meilleure narration, davantage de personas ou davantage de constats bruts ne suffisent pas. Le [protocole](2026-11-28-mirofish-study/evaluation.md#2-comparaison-à-trois-bras) définit les trois options et les mesures.

Pas de nouvelle plateforme générale, dépendance de production, hook permanent, score de livraison ni collecte globale de conversations dans cette proposition. Les mécanismes opt-in restent absents quand le fournisseur n'est pas choisi. Les contrats et chemins canoniques de ShipGuard restent inchangés.

La licence amont est [GNU AGPL v3](https://github.com/666ghj/MiroFish/blob/7657031ac01184afe2cb220f5ee3545573b5e843/LICENSE). Cette livraison décrit des mécanismes et ne reprend aucun code amont. Si une reprise ou une distribution devient envisagée, déterminer séparément sa forme, ses dépendances et les obligations applicables ; cette étude ne conclut pas à une compatibilité juridique automatique avec ShipGuard MIT.

## 5. Enseignements du cas LCBFT

L'étude métier et ses preuves complètes appartiennent à [LCBFT #32](https://github.com/bacoco/lcbft/issues/32), publiées dans la [PR documentaire #41](https://github.com/bacoco/lcbft/pull/41) et son [dossier de preuves versionné](https://github.com/bacoco/lcbft/blob/eabd676b80ff6865df30bf4ffef7b519b384b97c/docs/etudes/mirofish-ux-2026-11-28/README.md). Ce document ne les duplique pas. Il retient des cas pédagogiques pour préparer une campagne et identifier exactement ce qui a été observé.

| Cas | Ce qui a été établi dans l'étude ciblée | Ce que ShipGuard peut en apprendre |
| --- | --- | --- |
| Deux formulaires ouverts, deux champs modifiés | TestClient a exécuté les routes normales avec deux comptes fictifs ; les deux POST ont répondu 303 ; SQLite et le HTML retourné montrent l'observation récente d'Alice remplacée par l'ancienne valeur envoyée par Bruno | Un succès HTTP ne suffit pas ; vérifier la conservation des modifications indépendantes et leur attribution |
| Page Parties sans import en attente | Avec un comparant et zéro import, réponse HTTP 200 contenant « Étape 2/6 : Personnes à confirmer » ; le template passe true à cette condition | Relier un message de prochaine action à l'état réel et au chemin qui l'a calculé |
| Synthèse « bloquée » et document de travail | Lecture des conditions : la barre peut annoncer bloquée alors qu'une analyse existante permet d'ouvrir le document de travail | Séparer disponibilité d'un document, état final et visa ; ne pas transformer une ambiguïté de libellé en blocage observé |
| Compteurs et destinations | Lecture des prédicats : un total de l'office ouvre une vue personnelle ; un compteur de signatures sous sept jours ouvre un tri sans ce filtre | Suivre l'effet d'un clic jusqu'au sous-ensemble affiché |
| Fiche interrompue par recherche ou preuve | Lecture des liens et de la navigation automatique ; le rejeu navigateur décide de la conservation effective de la saisie | Exercer les interruptions et le retour, sans conclure à partir d'une narration de persona |

Sources ponctuelles : [enregistrement de fiche](https://github.com/bacoco/lcbft/blob/d5f732323ab083f28eac39e5fcfe64ba7c359652/app/lcbft/fiche.py#L481-L526), [template Parties](https://github.com/bacoco/lcbft/blob/d5f732323ab083f28eac39e5fcfe64ba7c359652/app/lcbft/templates/parties.html#L4-L7), [synthèse de travail](https://github.com/bacoco/lcbft/blob/d5f732323ab083f28eac39e5fcfe64ba7c359652/app/lcbft/templates/synthese.html#L22-L46), [compteurs](https://github.com/bacoco/lcbft/blob/d5f732323ab083f28eac39e5fcfe64ba7c359652/app/lcbft/web.py#L1998-L2011), [recherche globale](https://github.com/bacoco/lcbft/blob/d5f732323ab083f28eac39e5fcfe64ba7c359652/app/lcbft/static/office-cartes.js#L48-L61).

**Limites essentielles :** TestClient établit un comportement HTTP applicatif et une persistance dans une instance synthétique ; il n'exécute pas le navigateur. Un document HTML chargé dans un navigateur par set_content peut établir une observation de DOM ou de rendu de ce document. Un submit intercepté ou simulé dans ce DOM ne mesure pas la route serveur, le réseau, la persistance, l'authentification ou une transaction réelle. Une capture de rendu ne transforme pas les autres propositions en tests de bout en bout. La provenance de chaque tentative et les éventuelles mesures complémentaires doivent être lues dans le dossier LCBFT, sans les fusionner.

Le cas d'écrasement est déjà connu et présenté aux auteurs de cette étude. Il peut servir de témoin de reproduction, pas de « nouveau défaut trouvé » attribué au futur générateur. Aucun de ces exemples ne démontre une supériorité de MiroFish ni ne justifie une règle juridique ou une nouvelle interdiction.

## 6. Décision et suite vérifiable

Choix recevables après comparaison : conserver l'existant, enrichir une consigne, adapter un fournisseur optionnel ou différer. L'état actuel recommande l'essai léger ; le raccord multi-acteurs reste une hypothèse.

Pour #242, le prochain livrable utile serait une petite campagne comparant A/existant, B/consigne enrichie et C/interactions multi-acteurs sur les mêmes tâches, sources et budgets. Pour #243, ce serait la cartographie des transformations d'une preuve dans les hôtes effectivement disponibles, puis des cas discriminants sur résultats fabriqués, citations légitimes et artefacts historiques. Un champ ajouté sans consommateur vérifié n'est pas une amélioration démontrée.

La [contre-expertise indépendante à effort maximal](2026-11-28-mirofish-study/evaluation.md#6-contre-expertise-ia-indépendante) est une exigence de cette future évaluation. Elle doit contester la nouveauté, la validité des attendus, les comparaisons de budget et la provenance. Elle n'est pas déclarée réalisée par cette publication documentaire. Aucun benchmark comparatif ni revue indépendante d'exécution n'est revendiqué.

Coordination : [Intention #403](https://github.com/bacoco/Intention/issues/403) porte acteurs, besoins et scénarios ; [Harnia #52](https://github.com/bacoco/Harnia/issues/52) porte le format partagé et son raccord aux exécuteurs ; [LCBFT #32](https://github.com/bacoco/lcbft/issues/32) conserve l'application et les preuves du cas concret. Les deux issues ShipGuard restent ouvertes après cette PR : la documentation ne réalise pas leurs critères d'essai.

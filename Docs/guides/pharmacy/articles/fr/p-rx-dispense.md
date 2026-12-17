---
guideId: p-rx-dispense
product: pharmacy
locale: fr
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: CLINICAL_PHARMACIST_ONLY
personas: [pharmacist, cashier]
lastVerified: origin/main@879d419
---

# Délivrer une ordonnance validée : substitution, délivrance partielle, validation et remise

## 1. Objectif

- Qui: Le caissier ou l'assistant peut réserver le stock et finaliser après validation ; seul un pharmacien décide des substitutions et valide.
- Résultat: Le stock est réservé, les contrôles de sécurité sont enregistrés, un pharmacien valide et le médicament est remis avec étiquettes imprimées.

## 2. Où commencer

- Chemin: Prescriptions › All prescriptions
- Raccourci d'ouverture: `/rx/<prescription id>`
- Sur téléphone ou tablette: L'application est une application web tactile : ouvrez le même écran dans un navigateur de téléphone ou de tablette.

## 3. Avant de commencer

- L'ordonnance est validée (ou partiellement délivrée). Aucune session de caisse n'est requise.
- Les médicaments contrôlés exigent l'identité du retireur avant validation et remise.

## 4. Étapes

1. Sélectionnez **Prescriptions**.
2. Sélectionnez **Ouvrir**. Ouvrez l'ordonnance validée depuis la liste.
3. Choisissez **Product to dispense**. Gardez le produit prescrit ou choisissez un autre produit listé. Un substitut exige la case ci-dessous et la décision d'un pharmacien. _(s'applique si: `perm:dispense.create`)_
4. Cochez **Patient consents to this substitution (pharmacist decision)** si cela s'applique. Cochez seulement après l'accord du patient. C'est une décision du pharmacien. _(s'applique si: `perm:dispense.signoff AND state:substitute=true`)_
5. Renseignez **Qté**. Pour une délivrance partielle, saisissez moins que le reste et renseignez **Reason for partial fill**. _(s'applique si: `perm:dispense.create`)_
6. Sélectionnez **Run safety checks and reserve stock**. _(s'applique si: `perm:dispense.create`)_
7. Vérifiez **Safety checks**. Lisez chaque contrôle. Un résultat bloquant doit être résolu avant validation. Un pharmacien peut utiliser **Override** sur les contrôles qui l'autorisent, avec un motif enregistré à son nom.
8. Sélectionnez **Save recipient**. Pour les contrôlés : choisissez qui reçoit, nom et pièce d'identité du retireur, puis enregistrez. Seuls les 4 derniers caractères sont conservés. _(s'applique si: `state:controlled=true`)_
9. Sélectionnez **Sign off as pharmacist**. _(s'applique si: `perm:dispense.signoff`)_
10. Choisissez **Mode de paiement**. Enregistrez le mode de paiement du client pour les registres de la pharmacie. _(s'applique si: `perm:dispense.complete AND state:dispensing=SIGNED_OFF`)_
11. Sélectionnez **Dispense**. _(s'applique si: `perm:dispense.complete AND state:dispensing=SIGNED_OFF`)_
12. Sélectionnez **Print labels**. _(s'applique si: `perm:dispense.complete`)_

## 5. Ce qui peut différer pour vous

- **Pas pharmacien** (`!perm:dispense.signoff`): La carte de validation indique **Only a licensed pharmacist can sign off.**. Un pharmacien doit valider avant que vous finalisiez.
- **Partiellement délivrée** (`state:rx=PARTIALLY_DISPENSED`): Le statut est **Partly dispensed** ; elle figure sous **Owed (partial)**. Rouvrez-la plus tard pour délivrer le reste avec les mêmes étapes.
- **Ordonnances électroniques** (`flag:pharmacy.inbound_inbox_erx`): L'autorisation de délivrance partielle des ordonnances électroniques est un réglage de la pharmacie (**Partial dispensing of e-prescriptions**) : autorisée, autorisée avec motif ou interdite.

## 6. Ce que vous devez voir en cas de réussite

Une carte « Délivrée » apparaît avec le reçu et l'indicateur atteint la dernière étape ; le statut devient Délivrée (ou Partiellement délivrée).

## 7. Corriger, annuler ou revenir en arrière

- Avant la remise, utilisez **Annuler la délivrance** : le stock réservé est libéré et l'ordonnance retourne dans la file. Si un lot réservé a été bloqué (rappel, quarantaine, péremption), utilisez **Re-pick lots**.
- Après la remise, pas d'annulation ici. Les retours passent par l'historique des ventes (voir le guide du reçu).

## 8. Problèmes courants

| Ce que vous voyez | Cause probable | Prochaine étape sûre |
|---|---|---|
| **The patient must consent to the substitution.** | Un substitut a été choisi sans consentement du patient enregistré. | Demandez au patient ; cochez seulement s'il accepte, ou revenez au produit prescrit. |
| **Seul un pharmacien peut décider d’une substitution.** | Seul un pharmacien peut décider d'une substitution. | Demandez au pharmacien de garde de poursuivre. |
| **A reserved lot was blocked (recall, quarantine or expiry). Pick other lots.** | Un lot réservé a été bloqué après la réservation. | Utilisez le bouton de nouvelle sélection et choisissez d'autres lots. |

## 9. Voir aussi, questions, version

- Guides liés: `p-rx-verify`, `p-pos-receipt-return`
- Dernière vérification sur: origin/main@879d419 (vérifié par rapport au code et aux ressources de langue livrés ; capture locale synthétique uniquement là où une capture est indiquée)
- Commentaires: Utilisez le lien de commentaires du panneau du guide pour signaler tout écart avec l'écran.

> Ces libellés s'affichent en anglais à l'écran (texte en attente de relecture native): "Prescriptions", "Product to dispense", "Patient consents to this substitution (pharmacist decision)", "Run safety checks and reserve stock", "Safety checks", "Save recipient", "Sign off as pharmacist", "Dispense", "Print labels"

> NEEDS_NATIVE_REVIEW : étapes cliniques, financières ou de consentement ; traduction automatique, à faire relire par un locuteur natif avant publication.

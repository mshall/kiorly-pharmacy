---
guideId: p-shift-close
product: pharmacy
locale: fr
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: FINANCIAL
personas: [cashier, manager]
lastVerified: origin/main@879d419
---

# Compter le tiroir et clôturer la session

## 1. Objectif

- Qui: Caissier ou responsable autorisé à la session ; entrées et sorties d'espèces exigent l'autorisation de tiroir.
- Résultat: La session est clôturée et un rapport Z affiche ventes, espèces attendues, espèces comptées et écart.

## 2. Où commencer

- Chemin: Point de vente
- Raccourci d'ouverture: `/pos`
- Sur téléphone ou tablette: L'application est une application web tactile : ouvrez le même écran dans un navigateur de téléphone ou de tablette.

## 3. Avant de commencer

- Terminez ou mettez en attente les paniers ouverts et vérifiez que les ventes hors ligne sont synchronisées.
- Comptez d'abord les espèces.

## 4. Étapes

1. Sélectionnez **Point de vente**.
2. Sélectionnez **Entrées / sorties d’espèces**. Seulement si des espèces ont été ajoutées ou retirées du tiroir : enregistrez **Entrée d’espèces** ou **Sortie d’espèces** avec un motif. _(s'applique si: `perm:pos.cash_drawer AND state:shift=OPEN`)_
3. Sélectionnez **Rapport X**. Facultatif : instantané en direct de la session ouverte. Il ne la clôture pas. _(s'applique si: `perm:pos.shift AND state:shift=OPEN`)_
4. Sélectionnez **Clôturer la session**. Saisissez **Espèces comptées** et confirmez. _(s'applique si: `any(perm:pos.shift | perm:pos.cash_drawer)`)_
5. Vérifiez **Rapport Z**. Lisez ventes, espèces attendues et comptées, écart, puis fermez la fenêtre.

## 5. Ce qui peut différer pour vous

- **Écart** (`state:variance!=0`): Un écart entre espèces attendues et comptées déclenche une alerte pour le responsable. Ne modifiez pas le comptage pour le masquer : recomptez puis signalez.
- **Sans autorisation de tiroir** (`!perm:pos.cash_drawer`): Le bouton entrées/sorties n'apparaît pas ; demandez à un responsable d'enregistrer les mouvements.

## 6. Ce que vous devez voir en cas de réussite

La fenêtre du rapport Z liste les totaux de la session. En caisse, le badge indique qu'aucune session n'est ouverte et la vente est suspendue jusqu'à une nouvelle ouverture.

## 7. Corriger, annuler ou revenir en arrière

- Une session clôturée ne peut pas être rouverte depuis cet écran. En cas d'erreur de comptage, prévenez le responsable avant la prochaine ouverture pour expliquer l'écart.

## 8. Problèmes courants

| Ce que vous voyez | Cause probable | Prochaine étape sûre |
|---|---|---|
| **Ouvrez une session de caisse pour commencer à vendre.** | Aucune session n'est ouverte. | Ouvrez une session avec le bouton d'ouverture. |
| **Saisissez un montant supérieur à 0, avec au plus deux décimales (par exemple 25,50).** | Les espèces comptées ne sont pas un montant valide. | Utilisez des chiffres et au plus deux décimales, puis confirmez. |

## 9. Voir aussi, questions, version

- Guides liés: `p-pos-sale`, `p-pos-offline-uncertain`
- Dernière vérification sur: origin/main@879d419 (vérifié par rapport au code et aux ressources de langue livrés ; capture locale synthétique uniquement là où une capture est indiquée)
- Commentaires: Utilisez le lien de commentaires du panneau du guide pour signaler tout écart avec l'écran.

> NEEDS_NATIVE_REVIEW : étapes cliniques, financières ou de consentement ; traduction automatique, à faire relire par un locuteur natif avant publication.

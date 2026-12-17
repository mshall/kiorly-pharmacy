---
guideId: p-barcode-scan
product: pharmacy
locale: fr
dir: ltr
status: MACHINE_DRAFT
riskTier: OPERATIONAL
personas: [cashier, assistant, pharmacist]
lastVerified: origin/main@879d419
---

# Scanner un code-barres en caisse, à la réception et dans le catalogue

## 1. Objectif

- Qui: Toute personne qui vend ou réceptionne du stock.
- Résultat: Le produit est trouvé ; à la réception, un code GS1 renseigne aussi lot et péremption à vérifier.

## 2. Où commencer

- Chemin: Point de vente
- Raccourci d'ouverture: `/pos  ·  /receiving  ·  /catalogue`
- Sur téléphone ou tablette: Un lecteur qui se comporte comme un clavier fonctionne dans le champ de scan sur tout appareil. Sur téléphone, vous pouvez saisir le numéro.

## 3. Avant de commencer

- Cliquez d'abord dans le champ de scan pour que le lecteur y écrive. Il est actif automatiquement en caisse.

## 4. Étapes

1. Renseignez **Scannez un code-barres ou saisissez un nom**. En caisse : scannez ou saisissez le code-barres ; l'article est ajouté au panier. _(s'applique si: `perm:pos.sell`)_
2. Renseignez **Scanner le code-barres (GS1)**. À la réception : scannez le code GS1 du conditionnement. **Renseigne le produit, le lot et la péremption**. Comparez toujours lot et péremption avec la boîte. _(s'applique si: `perm:inventory.receive`)_
3. Renseignez **Rechercher**. Dans le catalogue : le champ de recherche accepte une marque, une substance ou un code-barres (**Nom commercial, principe actif ou code-barres**). _(s'applique si: `perm:catalogue.read`)_

## 5. Ce qui peut différer pour vous

- **Hors ligne** (`state:online=false`): La caisse cherche le code dans le catalogue hors ligne ; s'il est absent : **Aucun article avec ce code-barres dans le catalogue hors ligne.**
- **Scan de numéros de série** (`flag:pharmacy.serial_scan`): Le scan de numéros de série est un écran distinct, affiché seulement s'il est activé pour la pharmacie.

## 6. Ce que vous devez voir en cas de réussite

En caisse, l'article apparaît au panier avec son prix. À la réception, une ligne apparaît avec produit, lot et péremption renseignés.

## 7. Corriger, annuler ou revenir en arrière

- Retirez un article scanné par erreur du panier avec les boutons de quantité, ou de la liste de réception avec son bouton de suppression, avant de confirmer.

## 8. Problèmes courants

| Ce que vous voyez | Cause probable | Prochaine étape sûre |
|---|---|---|
| **Code-barres introuvable** | Le code-barres n'est pas au catalogue. | Cherchez par nom ; si le produit est nouveau, voyez le responsable du catalogue. |
| **Code-barres absent du catalogue** | Le code du conditionnement ne correspond à aucun produit. | Utilisez la recherche produit sous le champ de scan, puis saisissez lot et péremption à la main. |

## 9. Voir aussi, questions, version

- Guides liés: `p-pos-sale`, `p-receive-stock`
- Dernière vérification sur: origin/main@879d419 (vérifié par rapport au code et aux ressources de langue livrés ; capture locale synthétique uniquement là où une capture est indiquée)
- Commentaires: Utilisez le lien de commentaires du panneau du guide pour signaler tout écart avec l'écran.

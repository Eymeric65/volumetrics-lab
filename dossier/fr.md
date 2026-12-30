Comment les jeux affichent de la fumée, des nuages et du brouillard sans faire fondre votre GPU ? Ce lab, c'est mon terrain de jeu pour une vidéo sur exactement cette question. Trois scènes, trois façons de faire semblant qu'il y a un volume, qui tournent toutes **en direct dans votre navigateur** : pas de moteur, pas d'étape de build, juste du WebGPU et du WGSL bruts que j'ai écrits moi-même.

La première version était sous Godot. Tout allait bien jusqu'au moment où j'ai eu besoin des compute shaders sur le web : l'export web de Godot ne les a pas. Du coup j'ai tout passé en WebGPU brut, et honnêtement c'est la meilleure erreur du projet, parce que maintenant chaque pixel de brouillard, c'est du code que je peux vous montrer.

Vous pouvez jouer avec chaque scène depuis les cartes en bas de cette page. Il vous faut un navigateur avec WebGPU (Chrome, Edge, Safari 26+ ou un Firefox récent). Si le vôtre ne l'a pas, le lab vous le dit au lieu de vous afficher un écran noir.

## L'idée : trois espaces pour un volume

Le vrai rendu volumétrique, ça coûte cher : pour chaque pixel, on avance le long du rayon et on échantillonne la densité encore et encore. L'astuce des jeux, c'est de choisir **où** vit le volume, comme ça on le calcule une fois et on le réutilise. Chaque scène choisit une réponse différente :

1. **La fumée de CS2** : le volume vit dans le **monde**. Une grille de voxels fixée à la map.
2. **La petite planète** : le volume vit dans la **caméra**. Des grilles qui ont la forme du frustum de la vue (des froxels).
3. **Le brouillard au sol** : il n'y a **pas de volume du tout**. Des feuilles plates empilées sur le sol, poussées par une simulation de fluide 2D.

## Scène 1 : la fumée de CS2

![La scène de la fumée](../assets/smoke.webp)

La fumigène a maintenant son propre article, avec toutes les étapes et une comparaison avec la vraie : [Recoder la fumigène de Counter-Strike 2](https://eymeric.me/fr/chauquest/cs2-smoke/).

La fumée de Counter-Strike 2, c'est la raison pour laquelle j'ai commencé tout ça. Une grenade remplit la pièce, passe par les portes, et on peut tirer dedans pour y faire des trous. Comment ?

La map est une grille de voxels avec des **cellules de 0,1 m**, précalculée une seule fois au chargement. Quand vous lancez, un Web Worker remplit un **budget de volume** à partir du point d'impact, les cellules les plus proches d'abord. Mon premier essai, c'était un simple parcours de graphe sur les voisins... et ça fait pousser un losange, pas un nuage. La solution, c'est un fast march (une résolution eikonale) : le front devient rond.

Ensuite un shader fait un ray-march de ce champ sur tout l'écran, érodé par du bruit, avec 5 pas vers le soleil et une fonction de phase de Henyey-Greenstein pour que la fumée s'illumine quand on regarde vers la lumière. Les balles et les grenades HE sont des capsules que le shader creuse dans la fumée, et la fumée repousse.

Pas de TAA ici : chaque frame est mélangée avec la précédente, reprojetée, et les rayons jitterés deviennent une fumée bien smooth.

## Scène 2 : une petite planète avec son propre ciel

![La petite planète au coucher du soleil](../assets/planet-sunset.webp)

Une lune de 40 m avec une atmosphère de 16 m et des nuages entre 6 et 10 m d'altitude. On peut voler depuis l'orbite jusqu'à l'herbe.

Ici, l'air et les nuages ne sont **pas** ray-marchés par pixel. Ils vivent dans deux **grilles de froxels** : des textures 3D qui ont la forme du frustum de la caméra, remplies par des compute shaders à chaque frame. Une seule passe plein écran les lit ensuite à la profondeur de chaque pixel. Les couleurs du ciel viennent des tables du papier de Sébastien Hillaire de 2020 (transmittance et diffusion multiple), avec les vraies valeurs de Rayleigh, de Mie et d'ozone de la Terre remises à l'échelle de ma petite planète. C'est pour ça que le terminateur devient orange tout seul.

Pour les nuages, chaque froxel est échantillonné en un point jitteré et mélangé avec la frame précédente, comme ça le bord d'un nuage s'étale sur les cellules au lieu de se caler dessus. Appuyez sur **G** dans la scène pour voir les grilles, c'est assez satisfaisant.

## Scène 3 : un brouillard au sol qui n'est pas un volume

![La scène du brouillard au sol](../assets/fog.webp)

L'astuce la moins chère des trois, et peut-être ma préférée. Une clairière de nuit, un héros avec un bâton, et du brouillard à vos pieds. Il n'y a pas de volume : **16 feuilles plates** empilées au-dessus du sol, soulevées par la densité de brouillard d'une toute petite **simulation de fluide 2D** (les stable fluids de Stam, sur 128² cellules) qui suit le héros. Le brouillard est fin et en nappes, le sol se voit au travers par endroits : c'est celui de la forêt du remake d'Ocarina of Time que j'ai cherché à refaire.

Courez, faites un dash ou donnez un coup de bâton et le brouillard part en tourbillons. Les troncs et les pierres sont des murs dans la simu, donc un dash à côté d'une pierre fait contourner la pierre au brouillard. Appuyez sur **T** pour voir la texture de la simulation sur le sol et sur **L** pour passer de 16 feuilles à 1.

## Ce que j'ai appris

- Choisir **où** vit le volume compte plus que n'importe quelle astuce de shader.
- Le mélange temporel (réutiliser la frame précédente), c'est la sauce magique des trois scènes.
- WebGPU en 2026, c'est vraiment agréable à utiliser. Le plus dur, c'était les tests : chaque scène a un mode de test headless (`node tests/run.mjs`) qui tourne sur un WebGPU CPU, donc je peux vérifier un changement sans ouvrir de navigateur.

Le code est sur GitHub, chaque scène a son propre README avec les détails. La vidéo arrive, restez connectés !

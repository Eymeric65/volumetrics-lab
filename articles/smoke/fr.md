Comment la fumigène de Counter-Strike 2 sait-elle où sont les murs ? On la lance dans un couloir et elle remplit le couloir, on la lance à côté d'une porte et elle passe par la porte, et quand quelqu'un tire dedans il y a un trou. On dirait de la physique des fluides en plein milieu d'un jeu de tir compétitif, sur le PC grille-pain de votre pote.

Valve n'a jamais publié comment ça marche, donc je l'ai recodée de zéro pour comprendre. Il m'a fallu une dizaine de versions avant d'avoir un résultat proche de la vraie, et la dernière tourne **en direct dans votre navigateur** : la carte en bas de cette page l'ouvre. Cet article accompagne [ma vidéo sur le sujet](#), et il garde les détails que la vidéo a dû sauter.

**Avertissement :** c'est ma reconstruction, faite en regardant le jeu. Je ne garantis pas que Valve fait comme ça, je sais seulement que ça donne presque la même image.

*L'image en haut de cette page : sur la moitié gauche, Counter-Strike 2, capturé sur Dust 2. Sur la moitié droite, ma fumigène, dessinée sur la même rue.*

## Étape 1 : la forme

### Pourquoi une sphère ne suffit pas

Dans l'ancien Counter-Strike, une fumigène était simplement une sphère. Ça ne coûte rien, mais une sphère se fiche de la carte : elle traverse les murs, et on la voit de l'autre côté.

![Une sphère de fumée qui traverse les murs d'un couloir](../../assets/smoke-article/sphere-through-walls.webp)

*Une sphère dans le tunnel B de Dust 2 : les cases orange sont dans un mur.*

### Une grille et une propagation

On découpe donc la carte en petites cases, **une tous les 10 cm**, et pour chaque case on enregistre si elle est dans l'air ou dans un mur. C'est fait une seule fois, au chargement de la carte.

Quand la grenade atterrit, la fumée se propage de case en case à partir du point d'impact. La fumigène a une **capacité** : un nombre de cases qu'elle a le droit de remplir. Chaque nouvelle case coûte un. Quand la capacité arrive à zéro, la fumée s'arrête.

Toute l'astuce est là. La même fumigène prend plus de longueur dans un couloir qu'au milieu de nulle part, elle tourne au coin s'il y a de la place derrière, et elle s'arrête toute seule. Rien dans le code ne sait ce qu'est un couloir.

![La même capacité dans un couloir et en terrain ouvert](../../assets/smoke-article/corridor-vs-open.webp)

*La même capacité des deux côtés : 7,7 m de long dans le tunnel, un disque en terrain ouvert.*

### Ma première erreur : le losange

Ma première version était un parcours en largeur : on remplit tous ses voisins, puis les voisins de ses voisins. C'est la réponse du manuel, et ça donne ça :

![Un losange de cubes à côté d'une sphère de cubes](../../assets/smoke-article/diamond-vs-sphere.webp)

*À gauche : le parcours en largeur. À droite : ce qu'on veut.*

Un losange. Si on ne se déplace que de voisin en voisin, aller en diagonale coûte deux pas, donc les diagonales sont toujours en retard.

La solution, c'est de donner à chaque case un **coût** et de toujours remplir la case la moins chère d'abord. Avec la distance au point d'impact comme coût, le front devient rond.

*Pour les curieux :* dans la vidéo je dis « on enregistre la distance à notre point d'émission », et c'est bien l'idée. Dans le code, c'est un fast marching (il résout l'équation eikonale sur la grille), parce qu'un plus court chemin de voisin en voisin, même avec les 26, fait encore pousser un polyèdre à facettes. Le fast marching donne la vraie distance **en contournant les murs**, donc le front reste rond même après un coin.

Et le plus marrant : on change la règle, on change la forme.

![Un cône, un cœur et un cube de fumée](../../assets/smoke-article/shapes.webp)

*Le même code, trois autres règles. Inutile en match, mais ça montre que la forme n'est qu'une fonction de coût.*

## Étape 2 : l'afficher

À ce stade, la fumigène est un tas de cubes. La méthode classique pour afficher de la fumée dans un jeu, c'est de faire flotter plein de textures de fumée plates, face à la caméra. Si je fais ça pour chacune de mes cases, le PC de mon pote explose.

À la place, je colle **une seule** texture sur la caméra et je dessine la fumigène dessus. Pour chaque pixel, un rayon part de la caméra et avance dans la grille, 5 cm à la fois, en demandant à chaque pas « est-ce qu'il y a de la fumée ici ? ».

![Des rayons qui partent de la caméra et traversent la fumée](../../assets/smoke-article/rays.webp)

*24 rayons, dont 18 traversent la fumée.*

C'est ça, un effet volumétrique : **on ne dessine pas une surface, on traverse un volume**. Retenez cette phrase, elle rapporte deux fois plus loin.

## Étape 3 : la lumière

Après l'étape 2, on a une tache grise toute plate. Pour la lumière, j'ai dû lire quelques articles, et deux phénomènes suffisent :

1. **L'absorption.** Plus un rayon traverse de fumée, moins il reste de lumière. C'est la loi de Beer-Lambert de vos cours de chimie. Toute seule, elle donne une boule noire.
2. **La diffusion.** La fumée renvoie aussi de la lumière vers le joueur, parce que la lumière du soleil rebondit sur les particules. À chaque pas du rayon, un deuxième petit rayon (5 pas) part vers le soleil pour savoir combien de lumière arrive à cet endroit.

![À plat, absorption seule, éclairée, puis avec le bruit](../../assets/smoke-article/four-steps.webp)

*En haut : la tache plate, puis l'absorption seule. En bas : avec la lumière, puis avec le bruit de l'étape 4.*

## Étape 4 : le bruit

La version éclairée ressemble à un chamallow. Une vraie simulation de fluide coûte trop cher, donc on triche avec un **bruit 3D qui bouge avec le temps**.

Le bruit sert à deux endroits. Il grignote le bord de la fumée (jusqu'à 45 cm), et il décale l'endroit où le rayon lit la densité (jusqu'à 20 cm). Le deuxième, c'est un peu comme un mirage dans le désert : vous pensez voir une oasis alors que vous regardez le ciel. Ici, le rayon pense lire cette case et il lit celle d'à côté, et c'est ce qui cache la grille.

## Étape 5 : tirer dedans

Voilà le premier retour sur investissement de « on traverse un volume ». Le rayon lit une densité le long de son chemin, donc juste avant de la lire, on peut la modifier. C'est une opération booléenne (additionner, soustraire, intersecter deux volumes), et avec un volume c'est presque gratuit.

Pour une balle, je soustrais une fine capsule le long de sa trajectoire (0,3 m, elle se referme en 2 s). Pour la grenade explosive, une grosse (4,5 m, 4 s).

![Des trous de balles dans ma fumigène](../../assets/smoke-article/holes.webp)

*Une rafale dans ma fumigène. La vidéo dit « les 10 derniers tirs », mon code garde les 16 derniers.*

## Étape 6 : la faire tourner

Pour un jeu compétitif, on veut au moins 60 images par seconde, donc environ **16 ms par image**, pour tout le jeu. Ma version sans aucun compromis (un rayon sur chaque pixel, à travers toute la grille) prenait **23 ms** rien que pour la fumigène, en plein écran.

Deux changements ont réglé le problème :

- **Un rayon pour 4 pixels.** La fumée est dessinée à la moitié de la résolution sur chaque axe, puis agrandie. Pour quelque chose d'aussi flou que de la fumée, on ne le voit presque pas. Le seul point d'attention, c'est le bord des murs : chaque pixel prend le rayon qui s'est arrêté à sa propre profondeur, comme ça la fumée ne bave pas sur le mur.
- **Une boîte autour de la fumée.** La propagation donne les limites des cases remplies. Un rayon qui rate cette boîte n'est pas calculé du tout, et les autres n'avancent que dedans. Pour une fumigène de 27 m³, la boîte fait 58 m³, dans une grille de 2152 m³.

![La boîte jaune autour de la fumée](../../assets/smoke-article/march-box.webp)

*Les rayons n'avancent que dans la boîte jaune.*

Sur la même machine, le plein écran passe de **23 ms à 5 ms**, et quand la fumigène est plus loin, c'est environ 8 fois moins cher. Ces chiffres viennent de mon portable, les vôtres seront différents : le lab affiche le temps GPU, et les touches `K` et `O` coupent chaque optimisation.

Une dernière chose que la vidéo saute : chaque rayon part d'un point légèrement aléatoire, et chaque image est mélangée avec la précédente. C'est ce qui transforme des rayons granuleux en fumée bien smooth.

## Est-ce que c'est proche ?

J'ai enregistré la vraie fumigène sur Dust 2 et j'ai réglé la mienne dessus, image par image. Ce que j'ai mesuré après le réglage :

| | Counter-Strike 2 | La mienne |
|---|---|---|
| Croissance, de 10 % à 90 % de la taille | 0,42 s | 0,38 s |
| Dérive vers le haut (hauteurs d'image par seconde) | 0,0031 | 0,0038 |
| Vitesse des volutes (hauteurs d'image par seconde) | 0,0070 | 0,0070 |

**Ce qui colle :** la taille, le contour bosselé, la croissance, la dérive vers le haut, l'ombre au sol.

**Ce qui ne colle pas :** le haut de la mienne est un peu plus sombre et moins bleu, la vraie a des petites volutes qui rampent au sol que je n'ai pas, et mes trous de balles sont trop propres (les vrais sont déchirés). La fumigène de cette comparaison a aussi ses propres réglages de lumière : le rendu par défaut du lab est plus clair.

## À vous de jouer

Le lab a besoin d'un navigateur avec WebGPU (Chrome, Edge, Safari 26+ ou un Firefox récent). Les contrôles sont à l'écran, avec les touches de votre clavier (le tableau ci-dessous est en QWERTY). Voici ceux à essayer en premier :

| Touche | |
|---|---|
| Clic droit ou `E` | lancer une fumigène là où vous regardez |
| Clic gauche, `Q` | une balle, une grenade explosive |
| `1` à `5` | pièce fermée, cour, couloir, porte, bunker |
| `T` | les formes : libre, cube, cône, cœur |
| `B`, `X` | afficher les cases, cacher les murs |
| `K`, `O` | les deux optimisations, avec et sans |

Essayez le bunker (`5`) : la seule sortie est un tunnel de 10 cm de large, et la fumée le trouve.

## Conclusion

Voilà pour la fumigène ! Au final, il n'y a aucune physique des fluides : une grille, une propagation avec un budget, des rayons, deux lois pour la lumière et un bruit. Le code est sur GitHub, en WebGPU brut, sans moteur, et le README de la scène donne les détails que j'ai sautés ici.

La prochaine vidéo parle d'une autre fumée, celle qu'on a aux pieds dans le remake d'Ocarina of Time. Restez connectés !

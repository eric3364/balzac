# Connexion depuis une plateforme extérieure

Une plateforme de gestion ou d'apprentissage peut ouvrir Balzac pour ses apprenants, déjà connectés, et recevoir leur avancement et leur note. Le lien suit le standard [LTI 1.3](https://www.1edtech.org/standards/lti) : la plateforme est la « platform », Balzac est l'outil (« tool »). Balzac n'a pas passé la certification de 1EdTech : ne pas écrire « certifié ».

Code : `supabase/functions/lti`, `src/pages/LtiLogin.tsx`, `src/pages/LtiReturn.tsx`, `src/pages/School.tsx`, tables `lti_*`.

## Relier une plateforme

1. Donner à la plateforme :

| Valeur | Adresse |
| --- | --- |
| Connexion (« OIDC login initiation ») | `https://www.balzac.education/lti/connexion` |
| Arrivée (« redirect URI », « launch ») | `https://www.balzac.education/lti/arrivee` |
| Clés publiques (« JWKS ») | `https://rglaszkaqbagpbtursjf.supabase.co/functions/v1/lti/keys` |

2. Ajouter une ligne à `lti_platforms` avec ce qu'elle donne en échange : émetteur, `client_id`, adresses d'autorisation, de jeton et de clés. Rien de tout cela n'est secret. `is_active = false` ferme la connexion.

Une activité vise un niveau par la page `https://www.balzac.education/?niveau=1`. Sans niveau, elle porte sur tous les niveaux.

## Ce qui se passe

- **Compte.** Une personne se retrouve par sa plateforme et son identifiant chez elle, jamais par son courriel : personne n'entre ainsi dans un compte existant. Le compte créé porte une adresse en `@lti.invalid`, à laquelle aucun message ne peut partir, et le nom si la plateforme le transmet. L'organisme devient son école.
- **Accès.** Tous les niveaux sont ouverts sans achat (`payment_method = 'partner'`, prix 0) : l'organisme a payé chez sa plateforme. Il faut toujours valider un niveau pour passer au suivant.
- **Établissement.** Qui arrive avec le rôle « Administrator » trouve `/etablissement` : tous les apprenants de son établissement, leur avancement et leurs certifications, y compris ceux qui ne sont pas encore venus. La liste vient de la plateforme (« Names and Role Provisioning Services 2.0 »), relue à l'arrivée puis toutes les cinq minutes au plus. Un autre membre de l'équipe (« Instructor ») essaie les tests, sans ce suivi. Un établissement se reconnaît à son `deployment_id`.
- **Résultat.** Après une session, Balzac envoie « en cours ». Une fois le niveau certifié, il envoie « terminé » et le score. Un envoi manqué repart à la session ou à l'ouverture suivante.

## Sécurité

- La page de départ garde un secret dans l'onglet et n'en donne que l'empreinte. Une réponse interceptée, rejouée ou envoyée à quelqu'un d'autre n'ouvre rien ; elle expire en dix minutes.
- La note vient de `lti_answers`, que seule la fonction `validate-answer` remplit. Ce que le navigateur écrit n'y entre pas.
- `/lti/school` ne répond que pour l'établissement de la personne, gardé à son arrivée, et pendant douze heures : au-delà, elle repasse par sa plateforme, qui a pu lui retirer ce droit.
- Les tables `lti_*` sont fermées au navigateur. La clé de signature est créée par la fonction au premier besoin ; `/lti/keys` n'en publie que la partie publique.
- `/lti/arrivee` est un renvoi 307 du `.htaccess` : il garde le formulaire signé, que la fonction vérifie. Il manque donc sur l'aperçu de Lovable.

## Mettre en service

Dans cet ordre : la migration, les fonctions `lti`, `validate-answer` et `create-certification`, puis le site.

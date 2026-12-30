export const LTI_VERIFIER = 'lti_verifier';

const ERRORS: Record<string, string> = {
  inconnue: "Votre plateforme n'est pas reconnue, ou la demande est incomplète.",
  expiree: "Cette demande de connexion a expiré ou a déjà servi.",
  refusee: "La réponse de votre plateforme n'a pas pu être vérifiée.",
  demande: "La réponse de votre plateforme est incomplète.",
};

/** Page d'attente entre deux sites, ou explication si la connexion n'a pas abouti. */
export const LtiMessage = ({ error }: { error: string | null }) => (
  <main className="min-h-[60vh] flex items-center justify-center p-4">
    {error ? (
      <div className="text-center max-w-md" role="alert">
        <h1 className="text-lg font-medium">Connexion impossible</h1>
        <p className="text-sm text-muted-foreground mt-2">{ERRORS[error] ?? "Un problème est survenu pendant la connexion."}</p>
        <p className="text-sm text-muted-foreground mt-2">Revenez sur votre plateforme et ouvrez à nouveau Balzac.</p>
      </div>
    ) : (
      <p className="text-lg font-medium" role="status">Connexion à Balzac…</p>
    )}
  </main>
);

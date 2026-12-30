import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { LtiMessage, LTI_VERIFIER } from '@/components/LtiMessage';

/** Fin de connexion depuis une plateforme extérieure (docs/lti.md) : échange sa réponse contre une session. */
export default function LtiReturn() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const run = async () => {
      const params = new URLSearchParams(window.location.hash.slice(1));
      const [state, verifier] = [params.get('state'), sessionStorage.getItem(LTI_VERIFIER)];
      sessionStorage.removeItem(LTI_VERIFIER);
      if (params.has('erreur')) return setError(params.get('erreur'));
      if (!state || !verifier) return setError('expiree');

      const { data, error: refused } = await supabase.functions.invoke('lti/session', { body: { state, verifier } });
      if (refused || !data?.token_hash) return setError('expiree');
      const { error: notOpened } = await supabase.auth.verifyOtp({ token_hash: data.token_hash, type: 'magiclink' });
      if (notOpened) return setError('expiree');
      navigate(data.destination, { replace: true });
    };
    run().catch(() => setError('panne'));
  }, [navigate]);

  return <LtiMessage error={error} />;
}

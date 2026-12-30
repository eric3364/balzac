import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { LtiMessage, LTI_VERIFIER } from '@/components/LtiMessage';

const hex = (bytes: Uint8Array) => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');

/** Début de connexion depuis une plateforme extérieure (docs/lti.md) : garde un secret ici, puis demande qui est là. */
export default function LtiLogin() {
  const [searchParams] = useSearchParams();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      const verifier = hex(crypto.getRandomValues(new Uint8Array(32)));
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
      const { data, error } = await supabase.functions.invoke('lti/start', {
        body: { ...Object.fromEntries(searchParams), challenge: hex(new Uint8Array(digest)) }
      });
      if (cancelled) return;
      if (error || !data?.url) return setFailed(true);
      sessionStorage.setItem(LTI_VERIFIER, verifier);
      window.location.replace(data.url);
    };
    run().catch(() => !cancelled && setFailed(true));
    return () => { cancelled = true; };
  }, [searchParams]);

  return <LtiMessage error={failed ? 'inconnue' : null} />;
}

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

interface AnswerValidationRequest {
  question_id: number;
  user_answer: string;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    // Authenticate user
    const authHeader = req.headers.get('Authorization')!
    const token = authHeader.replace('Bearer ', '')
    const { data: { user }, error: authError } = await supabaseClient.auth.getUser(token)
    
    if (authError || !user) {
      return new Response(
        JSON.stringify({ error: 'Non autorisé' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const { question_id, user_answer }: AnswerValidationRequest = await req.json()

    // Get the question with its correct answer (server-side only)
    const { data: question, error: questionError } = await supabaseClient
      .from('questions')
      .select('answer, explanation, rule')
      .eq('id', question_id)
      .single()

    if (questionError || !question) {
      return new Response(
        JSON.stringify({ error: 'Question non trouvée' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Validate answer (case-insensitive, trimmed)
    const isCorrect = user_answer.toLowerCase().trim() === question.answer.toLowerCase().trim()

    // Compte ouvert depuis une plateforme extérieure : la réponse vérifiée ici fait la note envoyée (docs/lti.md)
    if (user.app_metadata?.lti) {
      const { error: recordError } = await supabaseClient
        .from('lti_answers')
        .upsert({ user_id: user.id, question_id, is_correct: isCorrect, answered_at: new Date().toISOString() })
      if (recordError) throw new Error(recordError.message)
    }

    // Return validation result
    // Include the correct answer only when the answer is incorrect (for learning purposes)
    return new Response(
      JSON.stringify({
        is_correct: isCorrect,
        correct_answer: !isCorrect ? question.answer : null,
        explanation: !isCorrect ? question.explanation : null,
        rule: !isCorrect ? question.rule : null
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )

  } catch (error: unknown) {
    console.error('Error in validate-answer:', error)
    const errorMessage = error instanceof Error ? error.message : 'Erreur inconnue';
    return new Response(
      JSON.stringify({ error: errorMessage }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})

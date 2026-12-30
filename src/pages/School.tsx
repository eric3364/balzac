import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

type Level = { level: number; progress: number | null; score: number | null; certified_at: string | null };
type Learner = { name: string; opened: boolean; last: string | null; levels: Level[] };
type SchoolData = { name: string; complete: boolean; levels: { level: number; name: string }[]; learners: Learner[] };

const day = (date: string) => new Date(date).toLocaleDateString('fr-FR');
const plain = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const share = (count: number, total: number) => (total === 0 ? '0' : `${count} sur ${total}`);

/** Suivi des élèves d'un établissement arrivé par sa plateforme (docs/lti.md). Le serveur ne donne que les siens. */
export default function School() {
  const { user, loading, signOut } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<SchoolData | null>(null);
  const [error, setError] = useState<'acces' | 'panne' | null>(null);
  const [search, setSearch] = useState('');
  const userId = user?.id;

  useEffect(() => {
    if (loading) return;
    if (!userId) {
      navigate('/auth', { replace: true });
      return;
    }
    let current = true;
    supabase.functions.invoke<SchoolData>('lti/school', { method: 'POST' }).then(({ data: received, error: refused, response }) => {
      if (!current) return;
      if (refused || !received) setError(response?.status === 403 ? 'acces' : 'panne');
      else setData(received);
    });
    return () => { current = false; };
  }, [loading, userId, navigate]);

  const shown = useMemo(() => data?.learners.filter(({ name }) => plain(name).includes(plain(search.trim()))) ?? [], [data, search]);
  const total = data?.learners.length ?? 0;

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card">
        <div className="container mx-auto px-4 py-4 flex flex-wrap justify-between items-center gap-4">
          <div>
            <h1 className="text-2xl font-bold text-primary">Suivi des élèves</h1>
            <p className="text-sm text-muted-foreground">{data?.name || 'Balzac Certification'}</p>
          </div>
          <div className="flex items-center gap-4">
            <Button variant="ghost" onClick={() => navigate('/dashboard')}>Essayer les tests</Button>
            <Button variant="outline" onClick={async () => { await signOut(); navigate('/auth', { replace: true }); }}>Déconnexion</Button>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-4 py-8 space-y-8">
        {error && (
          <Alert>
            <AlertTitle>{error === 'acces' ? 'Votre accès au suivi est terminé' : 'Le suivi ne répond pas'}</AlertTitle>
            <AlertDescription>
              {error === 'acces' ? 'Revenez à la plateforme de votre établissement et ouvrez de nouveau Balzac.' : 'Réessayez dans quelques minutes.'}
            </AlertDescription>
          </Alert>
        )}
        {!data && !error && <p role="status" className="text-muted-foreground">Chargement des élèves…</p>}
        {data && (
          <>
            {!data.complete && (
              <Alert>
                <AlertTitle>La liste peut être incomplète</AlertTitle>
                <AlertDescription>Votre plateforme n'a pas donné la liste de vos élèves. Vous voyez ceux de la dernière liste reçue.</AlertDescription>
              </Alert>
            )}
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
              <Figure title="Élèves ayant commencé" value={share(data.learners.filter(({ last }) => last).length, total)} />
              {data.levels.map(({ level, name }) => (
                <Figure key={level} title={`Certifiés niveau ${level}, ${name.toLowerCase()}`} value={share(data.learners.filter((learner) => learner.levels.some((l) => l.level === level && l.certified_at)).length, total)} />
              ))}
            </div>
            <div className="max-w-sm space-y-2">
              <Label htmlFor="search">Chercher un élève</Label>
              <Input id="search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
            </div>
            {shown.length === 0 ? (
              <p className="text-muted-foreground">{total === 0 ? 'Aucun élève pour le moment.' : 'Aucun élève ne porte ce nom.'}</p>
            ) : (
              <Card>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Élève</TableHead>
                      {data.levels.map(({ level, name }) => <TableHead key={level}>Niveau {level}, {name.toLowerCase()}</TableHead>)}
                      <TableHead>Dernière activité</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shown.map((learner, index) => (
                      <TableRow key={index}>
                        <TableCell className="font-medium">{learner.name || 'Nom non transmis'}</TableCell>
                        {learner.levels.map((level) => <TableCell key={level.level}><State {...level} label={`Niveau ${level.level}`} /></TableCell>)}
                        <TableCell>{learner.last ? day(learner.last) : learner.opened ? 'Venu, sans répondre' : 'Pas encore venu'}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Card>
            )}
            <p className="text-sm text-muted-foreground">L'avancement est la part des questions du niveau déjà réussies. Un niveau est certifié à partir de 75 %.</p>
          </>
        )}
      </main>
    </div>
  );
}

const Figure = ({ title, value }: { title: string; value: string }) => (
  <Card>
    <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">{title}</CardTitle></CardHeader>
    <CardContent><div className="text-2xl font-bold">{value}</div></CardContent>
  </Card>
);

const State = ({ progress, score, certified_at, label }: Level & { label: string }) =>
  certified_at ? (
    <div className="space-y-1">
      <Badge>Certifié, {score} %</Badge>
      <div className="text-xs text-muted-foreground">le {day(certified_at)}</div>
    </div>
  ) : progress === null ? (
    <span className="text-muted-foreground">Pas commencé</span>
  ) : (
    <div className="flex items-center gap-2">
      <Progress value={progress} aria-label={label} className="h-2 w-24" />
      <span className="text-sm">{progress} %</span>
    </div>
  );

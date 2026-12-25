-- Made by the real app with data version 11 (d969b60). Never change it.
BEGIN TRANSACTION;
CREATE TABLE project (id text primary key, body text not null) strict;
INSERT INTO project VALUES('garden','{"id":"garden","name":"garden","createdAt":1,"repositories":[{"repositoryId":"garden","access":"change"}],"notes":null}');
CREATE TABLE chat (id text primary key, body text not null) strict;
INSERT INTO chat VALUES('chat','{"id":"chat","projectId":"garden","title":"chat","agentId":"fake","modelId":"fake-large","effortId":null,"modeId":"edits","createdAt":1,"updatedAt":1,"waiting":[],"repositories":[{"repositoryId":"garden","access":"change","worktree":null}],"worksInFolder":true,"limit":null,"used":null,"rewoundAt":null,"removedAt":null}');
CREATE TABLE turn (
    id text primary key, body text not null,
    chatId text not null generated always as (body ->> 'chatId') stored,
    number integer not null generated always as (body ->> 'number') stored,
    unique (chatId, number)
  ) strict;
INSERT INTO turn VALUES('turn','{"id":"turn","chatId":"chat","number":1,"state":"done","stoppedBy":null,"problem":null,"startedAt":1,"endedAt":2,"checkpointId":null,"checkpointGaps":[],"usage":null,"models":[],"chosenModel":null,"removedAt":null}');
CREATE TABLE item (
    id text primary key, body text not null,
    chatId text not null generated always as (body ->> 'chatId') stored,
    turnId text not null generated always as (body ->> 'turnId') stored,
    number integer not null generated always as (body ->> 'number') stored,
    unique (chatId, number)
  ) strict;
INSERT INTO item VALUES('said','{"chatId":"chat","turnId":"turn","createdAt":1,"id":"said","number":1,"kind":"text","from":"agent","text":"I watered the plants."}');
INSERT INTO item VALUES('card','{"chatId":"chat","turnId":"turn","createdAt":1,"id":"card","number":2,"kind":"watch","source":{"kind":"pull-request","url":"https://github.com/a/b/pull/7","repository":"a/b","number":7,"title":"Warm"},"why":"signed-out","text":"Nobody is signed in.","note":null,"comments":[],"state":"open"}');
CREATE TABLE change (seq integer primary key autoincrement, body text not null) strict;
INSERT INTO change VALUES(1,'{"type":"repository","repository":{"id":"garden","name":"garden","folder":"/garden","trustedAt":1,"brings":[],"noCheckpoints":null,"noWorktrees":null,"addresses":[],"allowed":[],"sandbox":false,"setup":null,"test":null,"copies":[]}}');
INSERT INTO change VALUES(2,'{"type":"project","project":{"id":"garden","name":"garden","createdAt":1,"repositories":[{"repositoryId":"garden","access":"change"}],"notes":null}}');
INSERT INTO change VALUES(3,'{"type":"chat","chat":{"id":"chat","projectId":"garden","title":"chat","agentId":"fake","modelId":"fake-large","effortId":null,"modeId":"edits","createdAt":1,"updatedAt":1,"waiting":[],"repositories":[{"repositoryId":"garden","access":"change","worktree":null}],"worksInFolder":true,"limit":null,"used":null,"rewoundAt":null,"removedAt":null}}');
INSERT INTO change VALUES(4,'{"type":"turn","turn":{"id":"turn","chatId":"chat","number":1,"state":"done","stoppedBy":null,"problem":null,"startedAt":1,"endedAt":2,"checkpointId":null,"checkpointGaps":[],"usage":null,"models":[],"chosenModel":null,"removedAt":null}}');
INSERT INTO change VALUES(5,'{"type":"item","item":{"chatId":"chat","turnId":"turn","createdAt":1,"id":"said","number":1,"kind":"text","from":"agent","text":"I watered the plants."}}');
INSERT INTO change VALUES(6,'{"type":"item","item":{"chatId":"chat","turnId":"turn","createdAt":1,"id":"card","number":2,"kind":"watch","source":{"kind":"pull-request","url":"https://github.com/a/b/pull/7","repository":"a/b","number":7,"title":"Warm"},"why":"signed-out","text":"Nobody is signed in.","note":null,"comments":[],"state":"open"}}');
CREATE TABLE session (chatId text primary key, id text not null, isEarlier integer not null default 0) strict;
CREATE TABLE process (
    pid integer not null, "group" integer not null, started text not null, program text not null, mark text,
    primary key (pid, started)
  ) strict;
CREATE TABLE trust (repositoryId text primary key, digest text not null) strict;
CREATE TABLE prompt (chatId text primary key, text text not null) strict;
CREATE TABLE received (id text primary key, chatId text not null) strict;
CREATE TABLE setting (name text primary key, value text not null) strict;
CREATE TABLE repository (id text primary key, body text not null) strict;
INSERT INTO repository VALUES('garden','{"id":"garden","name":"garden","folder":"/garden","trustedAt":1,"brings":[],"noCheckpoints":null,"noWorktrees":null,"addresses":[],"allowed":[],"sandbox":false,"setup":null,"test":null,"copies":[]}');
CREATE TABLE IF NOT EXISTS "checkpoint" (
      id text not null, chatId text not null, repositoryId text, repository text not null, body text not null,
      primary key (id, repository)
    ) strict;
CREATE TABLE job (id text primary key, body text not null) strict;
CREATE TABLE sessionBefore (id text primary key, chatId text not null, session text) strict;
CREATE INDEX itemOfTurn on item (turnId);
CREATE INDEX resultOfChat on item (chatId, number) where body ->> 'kind' = 'result';
CREATE INDEX removedTurn on turn (chatId, number) where body ->> 'removedAt' is not null;
CREATE INDEX checkpointOfChat on checkpoint (chatId);
CREATE INDEX openItem on item (body ->> 'state') where body ->> 'state' in ('open', 'partly-accepted');
COMMIT;
PRAGMA user_version = 11;

# RIC — Mapeamento do ledger local para sincronização

**Finalidade:** análise preparatória RIC-9.5. Este documento compara o código local encontrado com o modelo remoto conceitual de [RIC-ARQUITETURA-SINCRONIZACAO.md](RIC-ARQUITETURA-SINCRONIZACAO.md). Não define schema definitivo nem autoriza implementação.

**Escopo aprovado pelo usuário:** sincronizar todo o estado financeiro: operações e partidas, carteiras e metadados, previsões a pagar e receber, metas, cofres, orçamentos e categorias relacionadas. A política geral de conflitos e de versão otimista está documentada; contratos concretos de evento, modelo remoto e implementação permanecem pendentes.

## Convenções de leitura

- **Fato no código** descreve comportamento ou estrutura observada no repositório.
- **Inferência** descreve uma consequência provável da comparação, ainda sujeita a validação.
- **Recomendação** indica trabalho ou decisão sugerida, não decisão aprovada.
- As cinco tabelas e os campos do documento de arquitetura são propostas conceituais. Os nomes e campos aqui mencionados não devem ser tratados como contrato aprovado.

## 1. Modelo financeiro local encontrado

### Operações e partidas

**Fato no código:** `src/finance/domain.ts` define operações dos tipos `revenue`, `expense`, `transfer`, `opening`, `reserve`, `release`, `adjustment` e `reversal`. Uma operação contém `id`, `idempotencyKey`, tipo, descrição, `createdAt`, partidas e, opcionalmente, `reversesOperationId` e detalhes (`category`, `subcategory`, `notes`). Cada partida contém `id`, `operationId`, `accountId`, `side` (`debit`/`credit`), `amountCents` e `currency`.

Valores precisam ser inteiros seguros e positivos. Uma operação deve ter ao menos duas partidas; débitos e créditos precisam se equilibrar separadamente por moeda. O tipo local de moeda aceita qualquer string não vazia, embora os fluxos atuais do RIC usem BRL. As partidas são materializadas com IDs determinísticos `${operation.id}:${índice}` e carregam o ID da operação.

`reverseOperation` cria uma operação nova que aponta para a operação revertida e inverte os lados de todas as partidas. Reversão de reversão não é permitida. A validação de snapshot exige que a reversão corresponda exatamente à inversão e que uma operação original não tenha mais de uma reversão.

### Contas, carteiras e semântica contábil

**Fato no código:** `Account` existe como tipo simples (`id`, `name`), mas não há store/catálogo persistente de contas no `LedgerRepository`. As partidas guardam `accountId` textual. Os fluxos usam IDs como `wallet:<walletId>`, `reserve:<walletId>`, `safe:<safeId>`, `income`, `expenses`, `opening-equity` e `balance-adjustment-equity`.

Carteiras têm registros separados em `sync_state`: `id`, `name`, `identifier`, `active`, `createdAt` e `updatedAt`. Há carteiras padrão com IDs estáticos (`wallet-cash`, `wallet-bb`, `wallet-nubank`, `wallet-other`) e carteiras criadas pelo usuário com IDs UUID. Desativar carteira não apaga o histórico.

**Fato no código:** abertura é contabilizada contra `opening-equity`, não como receita. Receita e despesa usam contas de resultado; transferência credita a carteira de origem e debita a de destino; reserva e liberação movimentam entre carteira e conta reservada; cofre movimenta entre carteira e conta identificada pelo cofre; ajuste usa `balance-adjustment-equity` e registra motivo nos detalhes. As regras e o sentido dos saldos são implementados nos fluxos de `ricLedger.ts`.

`reconstructBalances` é descrito no próprio código como projeção provisória de débito positivo/crédito negativo; a natureza formal das contas não é definida pelo ledger.

**Decisões aprovadas de interpretação:** o RIC adota Modelo C híbrido operacional; o ledger é a fonte única dos valores. O perímetro do produto é financeiro pessoal e profissional, com visões Trabalho, Pessoal e Consolidado, sem apresentação como contabilidade formal. Saldo inicial não é receita nem resultado operacional; ajuste concilia/corrige posição, não é receita/despesa, e conserva o motivo. Estornos são reconhecidos na data de registro, sem reescrever o original. Negativos são preservados e sinalizados para investigação, sem correção automática. Carteiras inativas ficam no total sob controle, mas não disponíveis para novas operações. Total sob controle soma livre, reservas e cofres sem dupla contagem.

Essas decisões definem semântica de produto, não metadados já presentes em `Account`. A forma de classificar Trabalho/Pessoal, a natureza formal das contas internas e como sinalizar/investigar valores negativos continuam sem implementação.

### Idempotência, outbox e armazenamento

**Fato no código:** operações geradas pelos fluxos do RIC usam UUID v4 e chave local `ric:<operationId>`. `operationFingerprint` deriva do tipo, descrição, referência de estorno, detalhes e conteúdo ordenado das partidas; não inclui o ID, a chave idempotente nem `createdAt`.

`LedgerRepository` usa IndexedDB schema versão 4 e stores `operations`, `entries`, `outbox` e `sync_state`. Há unicidade local para `operations.id`, `operations.idempotencyKey`, `operations.reversesOperationId` e `outbox.eventId`; entradas são indexadas por `operationId`. Cada commit grava operação, partidas, evento de outbox e estado/sequência numa única transação IndexedDB.

O evento local de outbox contém `eventId`, sequência numérica local, `operationId`, `createdAt`, status (`pending`/`acked`), snapshot da operação e, após ACK, `acknowledgedAt`. **Fato no código:** a sequência é local à store; não é associada a `deviceId`, cuja identidade também não está representada. O ACK marca eventos e o cursor local de envio avança apenas pelo prefixo contínuo confirmado. Esse cursor não representa recebimento remoto (pull).

**Protocolo conceitual aprovado, ainda não implementado localmente:** cada identidade estável de dispositivo terá sequência crescente própria, alocada atomicamente com a operação/outbox; não reutilizará números e será substituída por nova identidade se o estado de sequência se perder. Push envia por sequência, e ACK confirma o maior prefixo contínuo persistido pelo servidor. Pull usa cursor global de paginação do servidor e cursor local independente por dispositivo, aplicado atomicamente com a página. ACK e cursor de pull confirmam direções diferentes. Deduplicação remota deve persistir durante o período de reenvios/restaurações. Ver seção 2 de `RIC-ARQUITETURA-SINCRONIZACAO.md`.

O repositório também admite operações históricas que não têm evento de outbox, inclusive por compatibilidade com snapshots/migrações anteriores. Portanto, não se pode inferir que todo registro existente já esteja na outbox.

### Planejamento relacionado

**Fato no código:** `ricData` em `sync_state` contém previsões a pagar e receber, metas, cofres e orçamentos. Previsões mantêm descrição, valor em centavos, categoria, data, notas, recorrência, status, eventual data de baixa, `operationId` e `walletId`. Metas têm ID, nome, alvo, prazo opcional e criação. Cofres têm ID, nome, objetivo, carteira, meta opcional e criação. Orçamentos têm categoria, período e limite.

Previsões pendentes, metas, cofres e orçamentos não são operações/partidas por si sós. Dar baixa numa previsão cria uma operação financeira e registra a referência/status correspondente. A atualização de planejamento pode ser incluída atomicamente com esse commit; salvar carteiras ou planejamento diretamente altera `sync_state`, sem criar evento de outbox dedicado. Não há tombstone/flag de exclusão para esses registros mutáveis.

### Ciclo de vida encontrado e limites atuais

| Entidade atual | Ações documentadas no RIC local | Tratamento conceitual de sincronização |
|---|---|---|
| Operação financeira e partidas | Operações confirmadas são append-only; sem edição ou exclusão. | Imutáveis; nunca excluir fisicamente nem substituir por tombstone. Correção financeira usa reversão/compensação. |
| Carteira | Criar, editar metadados e desativar. Desativação preserva `Wallet.id`, contas derivadas e partidas. | Desativar não é excluir nem arquivar. Só a desativação está documentada localmente; eventual arquivamento/exclusão lógica exige definição própria e deve preservar referências. Exclusão física não pode remover IDs ainda usados no ledger. |
| Previsão a pagar/receber | Criar/alterar, manter pendente ou baixar; baixa referencia operação efetiva. | O estado pendente/baixado é conhecido; cancelamento, arquivamento ou exclusão não estão definidos. Não inferir que previsão baixada pode ser removida, pois há vínculo e histórico. |
| Meta | Cadastro mutável e progresso derivado de cofres. | Arquivamento, encerramento e exclusão lógica não estão definidos. Referências de cofres e histórico de progresso precisam ser considerados antes de eventual política. |
| Cofre | Cadastro mutável e movimentações via conta `safe:<id>`. | Encerramento/arquivamento/exclusão lógica não estão definidos. Não excluir conta derivada nem referências enquanto partidas a usarem. |
| Orçamento | Cadastro por categoria, período e limite. | Arquivamento ou exclusão lógica não estão definidos; períodos anteriores podem ser necessários a relatórios/histórico. |
| Categoria | Texto livre em operação/orçamento; não há entidade/catálogo local. | Não há entidade atual independente à qual atribuir tombstone. Alteração de texto não deve ser tratada como exclusão/renomeação global sem decisão. |
| Conta/ID contábil derivado | Não há catálogo persistido; IDs são strings em partidas e podem derivar de carteira/cofre. | Não excluir identidade referenciada por partidas; carteira inativa e cofre encerrado (se futuramente permitido) mantêm resolvibilidade histórica. |
| Identidade de dispositivo | Não existe entidade local; registro/remoto é futuro. | Revogação deve ser estado durável remoto e bloquear credenciais antigas. Reingresso/restauração requer reconciliação explícita. |

“Arquivar” e “excluir logicamente” são conceitos distintos: arquivar oculta/retira de uso ativo preservando entidade e relações; exclusão lógica é tombstone explícito e impede atualizações antigas de recriar a entidade. Nenhuma dessas ações está atualmente documentada como disponível para entidades de planejamento. Exclusão física remove dados e não deve ser confundida com nenhuma das duas.

**Implicação da decisão aprovada:** esses registros e seus relacionamentos fazem parte do estado que deverá chegar aos dispositivos vinculados, apesar de hoje não serem eventos financeiros do ledger. A decisão não transforma controles de planejamento em lançamentos contábeis nem define como representar sua criação, alteração ou exclusão remotamente.

### Backup

**Fato no código:** `backup/snapshot.ts` representa schema 4 com operações, partidas, outbox e `sync_state`, incluindo carteiras e planejamento. Valida fingerprints, IDs, relações, partidas materializadas, reversões, sequência e prefixo de ACK. O README declara que formato e criptografia B.2.2 são preservados. O backup não fornece identidade remota de usuário/dispositivo. Preferência de tema fica em `localStorage` e não é parte do snapshot financeiro.

## 2. Mapeamento entre entidades locais e tabelas remotas

O mapeamento abaixo é uma comparação conceitual com os campos candidatos listados na arquitetura; não afirma que o esquema remoto foi aprovado.

| Tabela remota proposta | Correspondência local | Avaliação e lacunas |
|---|---|---|
| `user_devices` | Nenhuma entidade de usuário ou dispositivo no ledger local. | `device_id`, `user_id`, rótulo/plataforma e revogação não têm origem local e dependem de registro futuro. A política conceitual agora exige identidade estável e sequência independente por dispositivo; o UUID de uma operação não é ID de dispositivo. |
| `sync_events` | `outbox` aproxima a ideia de evento pendente; `eventId`, `sequence`, `createdAt`, `operationId` e snapshot da operação fornecem material para evento financeiro. | O conceito de sequência por dispositivo e idempotência está definido, mas o código não associa `sequence` a `device_id`. Também faltam `user_id`, versão do contrato, tipos de eventos para estado mutável, `aggregate_id` genérico e chave global de idempotência. `eventId` local é separado do `operationId`. Evento local pode não existir para operação histórica; alterações diretas de carteira/planejamento não geram evento. |
| `financial_operations` | `operations` contém ID, tipo, descrição, horário, detalhes, chave de idempotência, partidas e referência de reversão. | A tabela proposta pode representar a operação se preservar todos os campos sem perda. Um resumo com `amount_cents`/`currency` não substitui as várias partidas; valor total/moeda não está armazenado como campo derivado na operação local. Dados de origem/dispositivo e evento não existem localmente. |
| `ledger_entries` | `entries` corresponde diretamente às partidas: ID, operação, conta, moeda, lado e centavos. | É representação adequada da base do diário se preservar IDs e todos os campos e se houver validação transacional de balanceamento por operação e moeda. A semântica de `account_id` não é normalizada nem respaldada por catálogo local. `created_at` não existe por partida; a data vem da operação. |
| `sync_cursors` | `sync_state.cursor` e `nextSequence` são relacionados apenas ao envio local. | O cursor local atual confirma o prefixo da outbox; não existe cursor local de pull nem identidade do dispositivo que delimite os valores. A política conceitual distingue ACK de push, cursor global de pull e cursor local de pull; persistência e mapeamento ainda não existem. O formato remoto candidato por usuário/dispositivo/direção continua pendente. |

**Conclusão de adequação:** `financial_operations` mais `ledger_entries` conseguem representar os fatos contábeis locais em princípio, mas apenas se o contrato remoto for completo e preservar operação, detalhes relevantes, reversão, IDs e todas as partidas. O esboço resumido não basta para garantir equivalência sem perda. A inclusão de carteiras e planejamento no escopo está **aprovada pelo usuário**; no entanto, as cinco tabelas propostas não apresentam correspondência explícita para essas entidades mutáveis. Definir sua representação (por eventos/payload ou outra estrutura) continua pendente, não sendo motivo para excluí-las do escopo.

## 3. Campos e relacionamentos sem correspondência

### Locais sem destino remoto definido

- `Operation.idempotencyKey` e `StoredOperation.fingerprint` (a arquitetura propõe idempotência de evento, não especifica destino do fingerprint local).
- `OperationDetails.category`, `subcategory` e `notes`; campos de origem e regras de privacidade não estão especificados remotamente.
- `Operation.reversesOperationId` e a relação única de reversão, que precisam ser preservados sem converter estorno em edição/exclusão.
- IDs e metadados mutáveis de carteiras, inclusive `identifier`, `active`, `updatedAt` e a relação entre IDs de carteira e IDs contábeis `wallet:<id>`.
- Dados completos de carteiras, contas previstas, metas, cofres e orçamentos em `sync_state`; o escopo de sincronizá-los está aprovado, mas não há tabelas remotas correspondentes nem tipos de evento definidos para suas alterações.
- `OutboxEvent.status`, `acknowledgedAt`, sequência local e snapshot integral, que não se traduzem automaticamente para estado remoto de evento/cursor.
- Histórico anterior à outbox e a política de bootstrap para publicá-lo.

### Remotos sem origem local

- Identidade/conta `user_id`, identificação estável do dispositivo e metadados de registro/revogação.
- `contract_version`, versão de evento e schema de payload remoto.
- `device_id` associado à sequência; o requisito conceitual de sequência por dispositivo está definido, mas o vínculo local não existe.
- `received_at`, cursor global remoto, cursor local de pull e token/limite superior de paginação; apenas suas semânticas conceituais estão definidas.
- ACK remoto de aplicação de pull não faz parte dos controles obrigatórios definidos; sua eventual necessidade para retenção continua pendente.
- Origem/evento de criação e eventual política de replicação entre dispositivos.
- `financial_operations.amount_cents` e `currency`, se tratados como campos de primeira classe: a operação local não tem um único valor total/moeda, e operações multimoeda poderiam conter subtotais separados por moeda.
- Catálogo remoto de contas, natureza normal, nomes/atributos e regra de identidade das contas.

### Relações que precisam ser definidas

- Usuário → dispositivos → eventos e operações; dispositivo originador → sequência de evento.
- Evento → operação de domínio; decidir cardinalidade e como eventos futuros não financeiros coexistem.
- Operação → partidas; operação de reversão → operação original; preservar exatamente uma reversão conforme regra local atual.
- Carteira → contas contábeis de saldo livre/reservado e cofre → conta `safe:<id>`; essas relações hoje são convenções de ID/código, não FKs persistidas.
- Previsão paga/recebida → operação de baixa; cofre → carteira/meta; orçamento → categoria e período. Não há FK de categoria porque categorias são strings livres.
- Representação/persistência concreta dos cursores; conceitualmente, ACK de push é prefixo contínuo por dispositivo e cursor de pull é ponto global contínuo aplicado localmente.

### Necessidades por grupo sincronizado

Os requisitos de escopo abaixo estão **aprovados**. **Política conceitual aprovada:** tombstones, quando a exclusão lógica estiver autorizada para tipo específico, são eventos duráveis com identidade da entidade, versão, evento, data e dispositivo; integram sequência/outbox/push/ACK/pull e previnem ressurreição. Operações/partidas não podem ser excluídas; carteiras desativadas preservam identidade; ciclo de vida das outras entidades não é presumido. Formatos concretos de evento/payload, representação local/remota e elegibilidade de cada entidade permanecem pendentes.

| Grupo | Fatos no código | Necessidade para sincronizar sem perder significado | Estado das decisões |
|---|---|---|---|
| Operações, classificação e partidas | Operações confirmadas e partidas são append-only; partidas formam o saldo e precisam balancear por moeda. Classificação é atributo da operação, separado de `entries`; operações históricas sem o campo são não classificadas. | Replicar operação e partidas integralmente; transportar `OPERATION_CLASSIFICATION_CHANGED` como evento idempotente da mesma operação; atualizar projeção e outbox local atomicamente; preservar IDs, lados e vínculo de estorno. | Atributo, valores, herança, evento conceitual, sequência/ACK/cursor e UX conceitual aprovados; schema/payload, bootstrap e implementação pendentes. |
| Carteiras e metadados (mutáveis) | Há ID, nome, `identifier`, ativo, criação e atualização; alterações diretas salvam `sync_state`. Carteiras desativadas preservam histórico. | Propagar desativação sem excluir entidade, ID derivado ou partidas. Só desativação está documentada; outra forma de exclusão exige decisão própria. | Controle otimista aprovado; representação remota pendente. IDs referenciados por partidas não podem ser removidos fisicamente. |
| Previsões a pagar e receber (mutáveis) | Previsões podem estar pendentes ou baixadas; baixa associa `operationId` e carteira. Pode haver recorrência mensal. | Manter baixa ligada à operação e convergir sem duplicar movimento; não inferir permissão de exclusão do estado baixado. | Controle otimista aprovado; eventos, atomicidade remota, ciclo de vida individual, eventual tombstone e recorrência entre dispositivos pendentes. |
| Metas (mutáveis) | Meta tem ID, nome, alvo, prazo opcional e data de criação; não cria partidas. Progresso deriva de cofres vinculados. | Preservar referências e histórico derivado; qualquer exclusão futura depende de política própria para a meta. | Controle otimista aprovado; representação, referências e permissão de arquivar/excluir pendentes. |
| Cofres (mutáveis, relacionados ao ledger) | Cofre associa carteira e, opcionalmente, meta; usa conta `safe:<id>` e movimentações contábeis. | Preservar identidade da conta e movimentos históricos; eventual encerramento não remove partidas nem referência da conta. | Controle otimista aprovado; modelo de evento, relações e ciclo de vida individual pendentes. |
| Orçamentos e categorias relacionadas (mutáveis/textuais) | Orçamento associa categoria textual, período e limite; categorias não têm entidade/catálogo local. | Preservar valores categóricos usados no histórico. Mudança textual não é exclusão global; período pode ser relevante a relatórios históricos. | Controle otimista aprovado; identidade/normalização e ciclo de vida de orçamento pendentes; categoria não tem tombstone próprio no modelo atual. |

**Concorrência e exclusões:** entidades mutáveis usam controle otimista e rejeitam base desatualizada; não há `last-write-wins`. A política conceitual de tombstone e antirressurreição está aprovada, mas elegibilidade por tipo e representação concreta permanecem pendentes. A UX conceitual está especificada na seção 6.1; sua implementação permanece pendente. Exclusões concorrentes do mesmo item são idempotentes; edição concorrente segue o conflito de versão já definido. O código local ainda não implementa versão, tombstone, revogação ou reconciliação de dispositivo. Ver seções 2.1, 6 e 6.1 de `RIC-ARQUITETURA-SINCRONIZACAO.md`.

O ACK confirma persistência do evento de exclusão no servidor, não que outros dispositivos o receberam. Só o cursor de pull avançado de cada dispositivo autorizado demonstra aplicação local. A ausência em uma página não exclui entidade; o tombstone precisa ser transmitido mesmo a dispositivo que ficou offline.

## 4. Regras de integridade que precisam ser preservadas

1. **Diário append-only:** operação confirmada e partidas não são editadas nem apagadas; correções financeiras são novas operações, em particular estornos ou ajustes explícitos.
2. **Equilíbrio contábil:** soma de débitos igual à soma de créditos por operação e por moeda, validada atomicamente no servidor e no cliente.
3. **Precisão:** centavos inteiros seguros; nunca somar moedas distintas nem presumir uma única moeda por operação sem validar o domínio.
4. **Identidade das partidas:** preservar `entry.id` e associação `operationId`; atualmente IDs são derivados do ID da operação e índice. Reordenação ou regeneração pode alterar identidade e checksums.
5. **Estornos:** preservar a referência original e a inversão exata dos lados, além da unicidade de estorno por operação conforme validação local.
6. **Idempotência:** reenvio idêntico deve reconhecer a mesma operação/evento; mesma chave/ID com conteúdo divergente deve falhar explicitamente. A unicidade atual só é garantida dentro de um IndexedDB local.
7. **Atomicidade local:** aplicação remota de pull precisa gravar evento, operação, partidas, estado relacionado e cursor de recebimento atomicamente. Push não deve marcar outbox como ACK sem confirmação explícita do servidor.
8. **Controles direcionais contínuos:** ACK de push confirma o maior prefixo duravelmente persistido pelo servidor para um dispositivo. Cursor de pull é local e só avança depois da aplicação durável de página estável, sem saltos. Um controle não substitui o outro.
9. **Sequência e recuperação:** cada dispositivo terá identidade estável e sequência crescente independente, alocada na transação local com outbox; lacunas bloqueiam ACK além do prefixo contínuo. Reenvios preservam identidade, sequência e payload; deduplicação deve sobreviver ao período de possíveis retries/restaurações.
10. **Retenção:** sincronizar não exclui evento financeiro histórico. Limpeza local da outbox só remove confirmação comprovada e evento dispensável à recuperação/auditoria; retenção de registros remotos de deduplicação precisa cobrir o período possível de reenvio/restore.
11. **Confiança nos controles:** ACK/cursor apresentado pelo cliente não é aceito sem validação do servidor. Cursor só avança por sequência completa e confirmada/aplicada.
12. **Transferências:** origem e destino são carteiras distintas; duas partidas balanceadas da mesma moeda e não receita/despesa.
13. **Abertura, reserva e ajuste:** manter seus tipos e contrapartidas; não reclassificar abertura como receita, reserva como despesa ou ajuste como receita/despesa.
14. **Carteiras e histórico:** renomear/desativar não deve trocar identidade nem quebrar partidas históricas; desativação não é exclusão de conta/ledger.
15. **Interpretação aprovada:** total sob controle inclui contas ativas e inativas e soma saldo livre + reserva + cofres vinculados, uma vez cada; saldo disponível exclui carteiras inativas e valores segregados. A interface/código atuais ainda precisam ser comparados com essa regra antes de declará-la implementada.
16. **Saldos negativos:** preservar sinal/valor e encaminhar para investigação; não zerar, ocultar ou corrigir automaticamente. A leitura precisa distinguir saldo de período negativo por estorno de período anterior de eventual inconsistência de carteira/reserva/cofre.
17. **Data de estorno:** reconhecer efeitos no período/data do próprio estorno; manter original intacto e relacionado. Não alterar retrospectivamente período original.
18. **Perímetro e classificação aprovados:** o produto deverá oferecer Trabalho, Pessoal e Consolidado. Classificação é atributo da operação, não das partidas; valores e regras para ausência histórica, movimentações internas, estornos, compensações e alterações rastreáveis estão definidos em `RIC-CLASSIFICACAO-OPERACOES.md`. O código atual ainda não implementa esse atributo/evento.
19. **Previsões e baixa:** previsão pendente não afeta saldo. Operação de baixa e alteração de status/referência da previsão precisam manter consistência; recorrência cria previsão futura somente ao efetivar a ocorrência atual.
20. **Cofres, metas e orçamentos:** progresso de meta deriva de cofres vinculados; reserva em cofre permanece transferência entre contas; orçamento depende de categoria e período. Sincronizar só lançamentos financeiros não reproduz esses controles.
21. **Dados remotos privados:** validar propriedade de usuário/dispositivo no servidor e não confiar em `user_id` fornecido pelo cliente; conforme as exigências da arquitetura, aplicar RLS e não incluir chave administrativa no PWA.
22. **Backup/restore:** sincronização não pode alterar schema, envelope ou criptografia B.2.2 sem decisão separada; restaurar backup não deve gerar duplicação ou sobrescrita silenciosa no remoto.
23. **Classificação da operação:** atributo separado das partidas, com valores `TRABALHO`/`PESSOAL`; ausência histórica permanece não classificada e não é inferida. Transferências, reservas e cofres não recebem classificação de resultado. Reversão vinculada segue a classificação efetiva da original; operação compensatória independente recebe classificação própria.
24. **Alteração classificatória:** `OPERATION_CLASSIFICATION_CHANGED` registra operação, classificação anterior, nova, motivo, data e dispositivo de origem. A atualização local e o evento de outbox são atômicos. Eventos são append-only e idempotentes; alterar classificação não muda valor ou partidas.
25. **Concorrência classificatória:** preservar todos os eventos válidos. Serializar por operação e validar a classificação anterior declarada contra a projeção corrente; divergência gera conflito explícito, nunca sobrescrita silenciosa. Resolver com novo evento baseado no estado corrente, mantendo eventos conflitantes no histórico.
26. **Reconstrução e ordem:** reconstruir a classificação efetiva pelo valor da operação e aplicar alterações aceitas em ordem causal. Sequência por dispositivo preserva ordem local e lacunas bloqueiam aplicação posterior daquela sequência. Reversões vinculadas consultam a classificação efetiva da original, inclusive após correções.
27. **Conflitos gerais:** distinguir duplicata idempotente (mesma identidade e conteúdo, sem segundo efeito), conflito concorrente (evento válido baseado em estado anterior obsoleto, preservado para resolução) e evento inválido (contrato, autorização ou integridade inválidos, sem aplicação). Preservar histórico financeiro e não resolver conflitos com `last-write-wins`.
28. **Tombstones e pull:** tombstone autorizado é evento durável sequenciado; sua ausência em página não significa exclusão. Cada dispositivo autorizado deve receber e aplicar o tombstone antes de qualquer coleta física.
29. **Antirressurreição:** atualização antiga posterior a tombstone é rejeitada ou encaminhada a resolução explícita. Backup antigo/restauração e reenvio não substituem estado remoto mais novo; exigem reconciliação autoritativa.
30. **Revogação:** dispositivo revogado tem situação registrada e credenciais antigas não podem voltar a sincronizar. Revogação não apaga dados locais/remotos nem equivale a recebimento de tombstones.
31. **Coleta física:** não remover tombstone enquanto houver dispositivo autorizado sem prova de cursor posterior à exclusão, possibilidade de restauração antiga não reconciliada, ou dependência de auditoria/recuperação. Sem prazo arbitrário; sem prova, manter tombstone.

## 5. Dados locais que não devem ser sincronizados

**Fato no código:** o tema (`ric-theme`) é preferência de interface fora do snapshot financeiro; o código de recuperação do backup não é armazenado pela aplicação. Cache PWA e estados transitórios de tela também não são dados do ledger.

**Fora do escopo aprovado, conforme o modelo local e recomendação de privacidade:** tema (`ric-theme`), cache/service worker e estado transitório de telas. O código de recuperação não é armazenado pela aplicação. Arquivos de backup, chave e código de recuperação B.2.2 não devem ser enviados automaticamente; preservar o fluxo e o formato locais. Se no futuro houver decisão de sincronizar alguma preferência, será escopo separado.

Há operações de demonstração legadas no banco. O código as identifica por prefixos de chave de idempotência (`demo-`, `poc05:`) ou marcadores de descrição para excluí-las de projeções visíveis; elas continuam armazenadas no ledger e podem ter outbox. **Não há um atributo de domínio durável que declare “demonstração”.** Portanto, não há base segura para excluí-las automaticamente da sincronização por heurística. A política de inclusão/exclusão exige decisão e um critério confiável; até lá, a sincronização não deve filtrar ou transmitir essas linhas silenciosamente.

Dados de dispositivo em excesso, identificadores de carteira cujo conteúdo possa ser sensível e quaisquer dados não necessários à replicação também devem ser minimizados, mas a classificação de `wallet.identifier` não está definida no código consultado.

## 6. Riscos e incompatibilidades identificados

1. **Perda de significado por resumo:** uma operação local é um conjunto de partidas, não apenas valor/moeda/tipo. Guardar apenas um total compromete transferências, ajustes, reservas, estornos e equilíbrio auditável.
2. **Contas opacas:** `account_id` não aponta para catálogo persistido. Replicar partidas sem definir identidade e semântica da conta pode combinar IDs iguais com significados diferentes ou perder relação com carteira/cofre.
3. **Escopo de moeda:** a validação é por moeda e o tipo aceita strings; um schema remoto de moeda única ou código fixo de três caracteres pode restringir operações válidas ou alterar interpretação.
4. **IDs não uniformes:** operação e eventos usam UUIDs, partidas usam ID derivado, carteiras padrão usam strings estáticas e IDs contábeis têm prefixos. Um requisito de UUID global para todas as entidades não corresponde ao modelo atual.
5. **Sequência não é por dispositivo (lacuna de implementação frente ao protocolo):** sequência local não inclui `device_id`, e não existe identidade estável local. O protocolo agora exige sequência persistente por identidade e nova identidade quando o estado se perde; backup/restauração ainda requer política de vínculo para não reutilizar sequência nem duplicar eventos.
6. **Histórico sem outbox:** operações antigas podem existir sem evento. Tratar outbox como inventário completo deixa dados fora do primeiro sync; fabricar eventos durante sync pode alterar semântica, ordenação e confirmação.
7. **Mutabilidade sem eventos/tombstones (lacuna de implementação):** alterações de carteiras e `ricData` sobrescrevem estado local e não geram evento independente; não há versão nem tombstone local. O protocolo define prevenção de ressurreição, mas ainda não há representação para reproduzir exclusões lógicas nem resolver alterações concorrentes.
8. **Colisão/edição de IDs:** fingerprints e IDs de entrada dependem do conteúdo/ordem; serialização remota, canonicalização ou reconstrução com ordem distinta pode falhar validação ou comprometer idempotência.
9. **ACKs e cursores distintos (lacuna de implementação):** o cursor local atual é outbound ACK e não há cursor local de pull. O protocolo agora separa ACK contínuo devolvido pelo servidor para push do cursor local de pull; misturá-los pode pular evento não aplicado. Um recibo remoto de pull (`sync_ack`) só será considerado se necessário para retenção.
10. **Restore e identidade:** backup não carrega identidade de usuário/dispositivo nem cursores remotos. Um restore pode representar os mesmos registros numa instalação diferente. Sem política explícita de vinculação/importação há risco de duplicidade ou de substituir dados locais.
11. **Fingerprint é local:** seu escopo exclui ID, chave e horário. Não é hash global de evento nem prova de integridade remota; reutilizá-lo como tal seria inferência incorreta.
12. **Semântica formal de conta ainda incompleta:** regras operacionais de total, disponibilidade, estorno e negativos foram aprovadas. A resolução local das identidades conhecidas também foi aprovada como dinâmica, sem catálogo persistido nesta etapa; o reconstrutor continua sendo `debit - credit` e não há natureza persistida para contas. Validação remota não deve inferir natureza patrimonial completa apenas de `side`.
13. **Privacidade de metadados:** notas, categorias, nomes e identificador de carteira podem revelar informação pessoal; não há classificação de dados nem política de retenção aprovada.
14. **Alteração simultânea de planejamento:** eventos financeiros imutáveis convivem com estado de planejamento mutável. “Última gravação vence” pode perder previsões/metas ou quebrar vínculo de baixa.

## 7. Decisões pendentes, com justificativa e impacto

| Decisão pendente | Por que é necessária | Impacto se ficar em aberto |
|---|---|---|
| Como representar e versionar carteiras, previsões, metas, cofres, orçamentos e categorias relacionadas no modelo remoto? | A inclusão de todos esses grupos foi aprovada, mas hoje vivem em `sync_state` e não têm tabela/evento remoto definido. | Sem representação e operações de sincronização, o escopo aprovado não pode ser realizado; dados mutáveis podem divergir ou ser perdidos entre dispositivos. |
| Como representar e versionar metadados de contas no contrato remoto, se forem necessários? | A resolução local aprovada usa constantes e entidades existentes, sem persistência própria; metadados remotos ainda não têm contrato. | Replicação inconsistente pode alterar apresentação ou interpretação entre dispositivos; natureza formal permanece pendente. |
| Schema completo de operação: detalhes, reversão, moeda, ordenação de partidas e timestamp. | Campos resumidos candidatos não cobrem o objeto local integral. | Perda de histórico, categoria/notas ou validação; impossibilidade de round-trip fiel. |
| Uma operação pode ter mais de uma moeda? Qual representação? | Validador permite balanceamento por moeda e tipo aceita string geral. | Schema com uma moeda/um total pode rejeitar ou corromper operações válidas. |
| Identificadores globais e namespace de chaves idempotentes por usuário/dispositivo/instalação. | As chaves atuais são locais (`ric:<uuid>`) e unicidade é local. | Reenvio/restauração pode duplicar ou conflitar com operações legítimas. |
| Como atribuir ID persistente de dispositivo e sequência por dispositivo, inclusive após backup/restore, reinstalação ou troca de usuário? | Não existe identidade de dispositivo no estado local atual. | Eventos podem ser atribuídos à origem errada ou sequência reiniciada/duplicada. |
| Como bootstrapar operações sem outbox e dados legados de POC. | Há registros históricos sem evento e heurística de demonstração não persistida como campo. | Primeiro sync pode omitir ou enviar indevidamente linhas históricas. |
| Qual codificação concreta terá o ACK contínuo e os cursores de push/pull? Um recibo remoto de aplicação do pull (`sync_ack`) será necessário para retenção? | As semânticas conceituais estão definidas, mas o cursor local atual só cobre push e não há protocolo implementado. | Representações incompatíveis podem avançar um cursor sem persistência/aplicação comprovada ou reter eventos além do necessário. |
| Como representar eventos/operações de carteira e planejamento, versões, exclusões e resolução de conflitos. | A política geral de versão otimista e rejeição de base obsoleta está aprovada, mas hoje os dados são sobrescritos sem outbox e sem tombstones. | Sem representação/aplicação, propostas rejeitadas podem não ser recuperáveis e exclusões podem ressuscitar dados em dispositivos offline. |
| Para quais tipos de previsões, metas, cofres e orçamentos permitir encerramento, arquivamento ou exclusão lógica? | Cada entidade tem relações e efeitos diferentes; não há política local comum de exclusão. Carteira só pode ser desativada conforme regra aprovada. | Autorizar exclusão genérica pode quebrar baixa, progresso de meta, conta `safe:<id>`, referências ou relatórios; sem decisão, não expor exclusão como comportamento presumido. |
| Como provar recebimento de tombstone por todos os dispositivos autorizados e lidar com dispositivos revogados, perdidos ou restaurados? | Hoje não há deviceId/cursor pull local, registro de revogação nem reconciliação de backups com estado remoto. | Coleta prematura pode permitir ressurreição. Sem prova, o tombstone precisa permanecer; não há prazo arbitrário que substitua a prova. |
| Quais condições e retenção de deduplicação permitem coleta física futura de tombstones? | É necessário distinguir confirmação de transporte, aplicação por dispositivo e recuperação/restauração histórica. | Coleta sem evidência pode aceitar reenvio antigo como estado novo ou perder trilha de auditoria; período/mecanismo ainda não foi definido. |
| Como representar tecnicamente o atributo e `OPERATION_CLASSIFICATION_CHANGED` em payload/schema versionado, sem alterar compatibilidade local e schema 4? | As decisões conceituais estão em `RIC-CLASSIFICACAO-OPERACOES.md`; o ledger/schema local atual não implementa classificação nem histórico de mudanças. | Representação incompatível pode perder a trilha, divergir entre clientes ou invalidar operações históricas/backups. |
| Implementar a UX conceitual de conflitos e definir se uma classificação pode voltar a Não classificada. | A experiência conceitual está definida na arquitetura; a interface ainda não está implementada. A possibilidade de remover uma classificação não foi decidida. | Sem UX implementada, conflitos permanecem difíceis de revisar; sem decisão sobre ausência posterior, não há opção válida para essa transição. |
| Política de sincronização e privacidade de `notes`, categorias e `wallet.identifier`. | Não há classificação de sensibilidade ou política remota definida. | Exposição maior que a necessária ou sincronização incompleta sem aviso. |
| Política para dados de demonstração legados. | Filtragem atual é heurística de UI, não atributo durável. | Exclusão automática pode remover dado do usuário; inclusão automática pode enviar amostras. |
| Integração entre restauração de backup e sync, incluindo dados locais já existentes. | Backup não contém usuário/dispositivo/cursores remotos; restauração explícita é exigida. | Duplicação, colisão ou substituição silenciosa de dados. |
| Canonicalização/hash e versionamento do contrato/payload. | Fingerprint local não é hash global e depende da representação local. | Retries podem divergir após mudança de versão ou serialização. |
| Validação remota de integridade por operação/moeda e ordem transacional. | Equilíbrio contábil é regra entre linhas, não restrição simples de coluna. | Um evento parcialmente gravado pode produzir ledger inválido. |

**Recomendação:** resolver primeiro escopo, identidade, contas e representação integral das operações; então definir eventos/cursor e compatibilidade; por fim fechar privacidade, políticas de conflito e contratos de API. Isso reduz o risco de desenhar API sobre uma projeção incompleta do domínio.

## 8. Recomendação de sequência para RIC-9.5

As etapas abaixo são recomendações de dependência documental, não autorização para executá-las.

1. **RIC-9.5.1 — Preparação do backend:** antes de qualquer infraestrutura, fechar escopo de dados sincronizados, catálogo de contas, representação fiel de operação/partidas/estornos, IDs, bootstrap histórico, privacidade e viabilidade dentro de R$ 0,00. Revisar a proposta remota à luz deste mapeamento. Criar serviço ou projeto não faz parte desta etapa documental.
2. **RIC-9.5.2 — Autenticação:** somente após a decisão de provedor e fluxo de conta/dispositivo. Definir vínculo explícito entre usuário, estado local existente e dispositivo; modo local deve continuar independente.
3. **RIC-9.5.3 — Sincronização inicial:** definir envelope versionado, codificação de sequência/ACK/cursor, eventual recibo de pull, `sync_push`/`sync_pull` e bootstrap sem duplicação, implementando as regras conceituais já registradas. Validar transação atômica e balanceamento antes de considerar o contrato completo.
4. **RIC-9.5.4 — Restauração e multidispositivo:** definir primeiro restauração confirmada, conflitos de dados mutáveis, revogação e operação de dispositivo novo; preservar diário imutável e evitar sobrescrita silenciosa.
5. **RIC-9.5.5 — Validação de segurança e consistência:** estabelecer critérios de isolamento por usuário, RLS e autorização no servidor, duplicidade, integridade por moeda, falha/retry, restore e auditoria. Nenhuma etapa de implementação deve ser iniciada sem autorização própria, orçamento permitido e critérios aprovados.

Este mapeamento não altera o ledger local, IndexedDB, migrations, backups, criptografia, regras financeiras nem dados existentes. Ele não cria backend nem serviço remoto.

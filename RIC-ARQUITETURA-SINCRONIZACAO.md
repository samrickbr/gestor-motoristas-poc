# RIC — Arquitetura de sincronização (referência técnica)

**Estado:** referência consolidada para planejamento futuro; não autoriza implementação.  
**Escopo financeiro disponível:** R$ 0,00. Nenhum serviço, projeto remoto, conta paga ou meio de pagamento está autorizado por este documento.

## Como ler esta referência

O repositório consultado contém `AGENTS.md` e `README.md`, mas não contém os textos aprovados de RIC-9.1, RIC-9.2, RIC-9.3 ou RIC-9.4. Portanto, este documento consolida como requisitos apenas as decisões explicitadas nos pedidos e as regras locais já documentadas. O protocolo conceitual de sequência por dispositivo, ACK contínuo de push e cursor global/local de pull está definido na seção 2; campos concretos de tabelas, formatos de payload/tokens e códigos de erro continuam como propostas para decisão, não contratos de implementação.

Os nomes de tabelas e operações abaixo são os nomes solicitados para a referência. Este documento não cria schema, banco, projeto Supabase, endpoint ou infraestrutura.

### Decisão aprovada de escopo — RIC-9.5

**Aprovado pelo usuário:** a sincronização multidispositivo deve contemplar todo o estado financeiro da aplicação: operações e partidas; carteiras e metadados; previsões a pagar e receber; metas; cofres; orçamentos e categorias relacionadas. O escopo não se limita ao ledger imutável.

**Ainda não definido:** esta aprovação de escopo não aprova tabelas adicionais, formatos concretos de eventos, estratégia de replicação de estado mutável, quais entidades de planejamento podem ser excluídas, IDs, codificação de cursores/ACK ou privacidade de campos. As regras conceituais de tombstones, prevenção de ressurreição e retenção estão na seção 2.1; não definem schema/API. As tabelas e APIs abaixo continuam propostas até que esses contratos sejam definidos.

### Decisões aprovadas de semântica financeira — RIC-9.5.2

- O RIC adota o **Modelo C — híbrido operacional**: o ledger é a única fonte da verdade dos valores; a classificação pertence à operação e as visões combinam essa dimensão com as partidas, sem criar fonte paralela de valores.
- O perímetro de produto é controle financeiro pessoal e profissional, com visões Trabalho, Pessoal e Consolidado. Isso não torna o RIC um sistema contábil formal; as visões ainda precisam de implementação e de uma forma explícita de classificar operações por contexto.
- A classificação Trabalho/Pessoal é atributo da operação, separado das partidas; os únicos valores são `TRABALHO` e `PESSOAL`, e ausência em operações antigas significa não classificada. Não inferir finalidade.
- Alterações de classificação são eventos conceituais append-only `OPERATION_CLASSIFICATION_CHANGED`, gravados localmente na outbox atomicamente com a atualização da projeção. O evento é idempotente e a concorrência deve ser preservada e exposta, nunca resolvida silenciosamente.
- Estorno vinculado deriva a classificação efetiva da operação original e acompanha suas correções classificatórias. Operação compensatória independente recebe classificação própria.
- Classificação não altera valores, partidas, saldos, IDs de contas ou resultado financeiro por si só. O ledger permanece fonte única dos valores.
- Saldo inicial é posição inicial, sem receita e sem participação no resultado operacional do período. Ajuste é conciliação/correção de posição, não receita nem despesa, e seu motivo deve permanecer registrado.
- Estorno tem efeito na data em que é registrado; a operação original permanece imutável e vinculada, sem reescrever seu período.
- Valores negativos devem ser preservados e sinalizados para investigação, sem zeramento, ocultação ou correção automática. A causa deve ser investigada para distinguir situação legítima de inconsistência.
- Carteiras inativas permanecem no histórico e no total sob controle, mas são excluídas do saldo disponível para novas movimentações.
- Reservas de carteira e cofres são valores segregados do livre. Total sob controle é livre + reservas + cofres, sem dupla contagem.

Essas decisões não definem natureza patrimonial formal para `opening-equity` ou `balance-adjustment-equity`. São regras de produto e interpretação operacional aprovadas, não uma declaração de conformidade contábil.

## 1. Arquitetura geral

### Requisitos informados

- O PWA é a primeira plataforma de uso.
- O IndexedDB continua sendo o armazenamento operacional local e o RIC deve funcionar sem conta e sem conectividade.
- A conta é opcional. Autenticação e sincronização não podem ser pré-requisitos para abrir o aplicativo ou registrar operações localmente.
- Supabase é uma opção futura de backend e PostgreSQL é o banco remoto considerado para essa opção. Não há autorização para criar projeto ou infraestrutura.
- A sincronização futura complementa o armazenamento local. Não substitui o ledger local nem cria uma segunda fonte de verdade para saldos.
- O diário permanece append-only: operações financeiras confirmadas são imutáveis; saldos locais continuam reconstruídos das partidas balanceadas.
- O estado financeiro sincronizado inclui também dados mutáveis de carteiras e planejamento, conforme a decisão aprovada de escopo. Essa decisão não torna esses registros operações contábeis nem altera as regras locais.
- Falha, indisponibilidade ou revogação do backend não deve apagar, bloquear nem desfazer dados locais.

### Fronteira lógica

```text
PWA ── operação local ──> IndexedDB / ledger local
 │                              │
 └── sincronização opcional ────┴──> backend futuro Supabase / PostgreSQL
```

O envio e recebimento são tarefas explícitas ou acionadas quando o aplicativo está aberto e há conectividade. Não se exige processo permanente em segundo plano. O comportamento exato de agendamento e acionamento automático permanece pendente.

### Grupos de dados incluídos e necessidades ainda sem contrato

| Grupo incluído (escopo aprovado) | Fato local e necessidade de sincronização | O que continua pendente |
|---|---|---|
| Operações, classificação e partidas | Operação e partidas permanecem associadas e balanceadas por moeda; classificação é atributo da operação, separado de `entries`. Mudança classificatória usa evento conceitual `OPERATION_CLASSIFICATION_CHANGED`, com outbox atômica. | Bootstrap histórico, campos concretos/envelope versionado, contrato remoto de referências, validação e implementação da UX de conflitos. A especificação conceitual da UX está na seção 6.1. |
| Carteiras e metadados | Carteiras podem ser criadas, identificadas, renomeadas e desativadas; sua identidade e histórico precisam permanecer. | Desativação não é exclusão. O RIC só documenta desativação; eventual arquivamento ou exclusão lógica de carteira exige definição própria e nunca pode apagar referências históricas. |
| Previsões a pagar e receber | Registros podem ser criados/alterados; baixa relaciona a previsão a uma operação financeira. | Ciclo de vida de previsão em aberto/baixada/cancelada e possibilidade de exclusão precisam ser definidos individualmente; baixa não apaga a operação financeira. |
| Metas | Dados de planejamento mutáveis; progresso é derivado de cofres vinculados. | Política individual de encerramento, arquivamento ou exclusão lógica pendente; preservar referências históricas necessárias ao cálculo e relatório. |
| Cofres | Dados mutáveis ligados a carteira e, opcionalmente, meta; movimentações geram partidas. | Política de encerramento/arquivamento/exclusão lógica pendente; eventual retirada do cofre não apaga movimentos do ledger nem ID histórico da conta. |
| Orçamentos e categorias relacionadas | Orçamentos são por categoria e período; categorias locais são valores textuais, não catálogo relacional. | Ciclo de vida do orçamento por período e eventual remoção precisam ser decididos. Categoria é texto usado nos registros, não entidade local com exclusão própria. |

**Dados fora do escopo financeiro aprovado:** preferências de interface, como tema, cache/service worker e estado transitório de telas. O código de recuperação, chaves e arquivos de backup criptografado não devem ser automaticamente sincronizados; preservar B.2.2. Essa delimitação é orientação de privacidade/recomendação alinhada ao código atual, não um contrato de retenção remoto.

Para dados mutáveis, criação/alteração e exclusões ainda exigem representação própria. **Política aprovada:** controlar versão por entidade mutável e rejeitar atualização baseada em versão desatualizada; não aplicar `last-write-wins`. Exclusões lógicas, quando aprovadas para uma entidade específica, geram tombstone durável conforme a seção 2.1; ainda não há decisão de produto para permitir exclusão de cada tipo de planejamento.

## 2. Contrato de sincronização

### Requisitos informados

O contrato deverá suportar:

- identificadores globais para eventos e operações;
- identidade do usuário e do dispositivo que originou cada evento sincronizado;
- sequência monotônica de eventos por dispositivo;
- versão explícita do contrato;
- idempotência em reenvios;
- outbox local e confirmação de eventos aceitos;
- cursores separados para envio e recebimento;
- retomada após fechamento do app, falha de rede ou interrupção parcial.

### Envelope lógico de evento

O exemplo abaixo é **proposta ilustrativa**, não formato aprovado:

```json
{
  "event_id": "<identificador-global>",
  "contract_version": 1,
  "user_id": "<identificador-do-usuario>",
  "device_id": "<identificador-do-dispositivo>",
  "device_sequence": 42,
  "idempotency_key": "<chave-estavel-do-evento>",
  "event_type": "financial_operation.created",
  "aggregate_id": "<identificador-da-operacao>",
  "occurred_at": "<data-hora-UTC>",
  "payload": {}
}
```

O payload de uma operação deve preservar valores monetários como centavos inteiros seguros e representar partidas com moeda, lado contábil e conta. A regra local de equilíbrio por moeda continua valendo. Campos exatos, algoritmo de geração de IDs, codificação canônica/hash do payload e política de compatibilidade entre versões estão pendentes.

### Evento conceitual de alteração da classificação

`OPERATION_CLASSIFICATION_CHANGED` integra o mesmo contrato de eventos, outbox e cursores. Seu conteúdo conceitual identifica a operação, a classificação anterior (incluindo ausência), a nova classificação (`TRABALHO` ou `PESSOAL`), o motivo, a data da alteração e o dispositivo de origem. Os metadados comuns do envelope identificam evento/chave idempotente e sequência do dispositivo. A atualização local da projeção da classificação e a inclusão do evento na outbox são atômicas. Este requisito não fixa campos concretos, tabela, API ou versão de payload.

Operações históricas sem classificação mantêm ausência; o servidor não infere nem cria eventos classificatórios para o bootstrap. A projeção de classificação é reconstruída do valor inicial da operação e da aplicação ordenada de eventos de mudança aceitos. Reversões vinculadas resolvem sua classificação efetiva seguindo a operação original, inclusive alterações classificatórias posteriores; operações compensatórias independentes carregam sua própria classificação.

### Outbox e cursores

- O outbox local guarda eventos ainda não confirmados pelo servidor. Enviar um lote não remove seus eventos.
- Cada dispositivo tem `deviceId` estável e sequência persistente, crescente e independente. A próxima sequência é atribuída na mesma transação da alteração local e da gravação do evento na outbox; um número atribuído nunca é reutilizado. Se o estado local da sequência for perdido, a instalação recebe nova identidade, sem reiniciar a sequência da identidade anterior.
- Eventos pendentes são enviados por dispositivo em ordem crescente de sequência. Eventos de dispositivos distintos não recebem uma ordem cronológica artificial.
- O servidor valida identidade/autorização do dispositivo, sequência, versão do contrato e idempotência. Só confirma depois de persistir duravelmente o evento e seus registros de deduplicação. Mesmo `event_id` com payload diferente é inconsistência rejeitada, não duplicata válida.
- O ACK de push é a maior sequência contínua duravelmente confirmada para aquele dispositivo. Lacunas impedem o avanço; eventos posteriores podem ser armazenados temporariamente, mas não confirmados fora de ordem. O dispositivo marca como confirmados apenas eventos cobertos pelo ACK.
- Reenvios preservam exatamente `eventId`, `deviceId`, sequência e payload originais. Reenvio idêntico é idempotente e não produz novo efeito financeiro.
- Repetir um envio deve retornar o resultado previamente aceito quando o ID/chave e o conteúdo forem idênticos; o mesmo ID com conteúdo divergente deve ser rejeitado como conflito de integridade.
- O servidor mantém cursor global crescente para eventos persistidos e disponibilizados ao usuário. Cada dispositivo mantém cursor local de pull. Paginação deve ser estável, usando continuação ou limite superior fixado para a consulta.
- O dispositivo grava duravelmente todos os eventos da página, consequências locais e cursor de pull atomicamente. Cursor só avança sobre a sequência completamente aplicada, sem saltos. Falha mantém o cursor anterior; retomada relê desde ele e reconhece efeitos repetidos por idempotência.
- ACK de push confirma o servidor sobre eventos originados no dispositivo. Cursor de pull confirma localmente eventos originados no servidor e aplicados no dispositivo. Um não substitui o outro: ACK não prova entrega a outros dispositivos e cursor de pull não prova recepção dos eventos locais pelo servidor.
- Não confiar em ACK/cursor fornecido pelo cliente sem validação do servidor. Deduplicação deve sobreviver ao período em que reenvios e restaurações ainda são possíveis. Histórico financeiro não é apagado por sincronização; outbox local só pode ser limpa quando confirmação estiver comprovada e o registro não for necessário à recuperação/auditoria.

### Protocolo conceitual de sequência, ACK e pull

O ACK de push é uma confirmação cumulativa por identidade do dispositivo, não uma confirmação isolada do lote. Por exemplo, se as sequências 10 e 12 estiverem duravelmente recebidas, o ACK permanece em 10 (ou no prefixo contínuo anterior, se 10 também não estiver disponível); ao persistir 11, o servidor pode avançar até 12. Uma resposta parcial não pode declarar confirmada uma sequência acima da primeira lacuna.

O cursor global de pull representa ordem de disponibilização/paginação no servidor, não uma cronologia causal comum entre dispositivos. A consulta deve fixar um limite superior ou token equivalente para que páginas da mesma leitura sejam estáveis; cursores são contínuos e não podem saltar eventos. Esquema do token, algoritmo de cursor e política de expiração permanecem pendentes.

Interrupções e retomada:

| Cenário | Comportamento exigido |
|---|---|
| Falha antes da persistência do evento no servidor | Não há ACK. O evento fica pendente e é reenviado com a mesma identidade, sequência e payload. |
| Servidor persistiu, mas o ACK não chegou | O dispositivo reenvia exatamente o evento; deduplicação retorna o estado previamente persistido, sem duplicar efeito, e o ACK contínuo é reapresentado. |
| Página pull recebida, falha antes da gravação local | Cursor permanece no último valor confirmado. A página é buscada novamente. |
| Página e efeitos locais gravados, interrupção antes do cursor | Na implementação requerida, efeitos e cursor estão na mesma transação, portanto o estado parcial não se confirma. Se encontrado por legado/falha fora dessa atomicidade, reaplicar idempotentemente e avançar só após confirmação durável de todos os efeitos. |
| Lacuna por evento pendente | Sequências posteriores podem ficar armazenadas temporariamente; ACK não atravessa a lacuna. Ao reenviar a sequência faltante e persistir, o ACK avança pelo prefixo contínuo. |
| Dispositivo offline por longo período | Mantém identidade, sequência e outbox; retoma pull pelo último cursor local e push pela ordem original. Eventos independentes continuam válidos; conflito de versão/estado é explícito. Relógio antigo não decide precedência. |
| Reenvio de evento já confirmado | Mesmos ID, dispositivo, sequência e payload são deduplicados e não criam partidas nem operação adicional. |
| Perda do armazenamento local | A nova instalação recebe nova identidade e inicia sequência própria. Não reinicia nem reutiliza sequência da identidade perdida; restauração/vinculação de eventos antigos exige política explícita. |

Exemplo com dois dispositivos: A envia sequências 41 e 42; B, independentemente, envia 7. O servidor persiste eventos e deduplicação de A e devolve ACK 42; persiste B e devolve ACK 7. Esses valores não são comparados entre si. No pull, cada dispositivo lê páginas pelo cursor global, aplica eventos e cursor local atomicamente. Se A receber a página e falhar antes do commit, repete do cursor anterior; se o ACK de B se perder após persistência, B reenvia o mesmo evento 7 e recebe confirmação sem segundo efeito. O cursor global ordena a paginação, sem alegar que A e B compartilharam sequência ou relógio.

Critérios verificáveis: nenhum evento é confirmado antes de persistência durável; nenhum cursor de pull avança antes da aplicação local durável; lacunas não são ignoradas; reenvios não duplicam efeitos financeiros; eventos de dispositivos distintos não são descartados por comparação de relógios; histórico financeiro permanece intacto.

### 2.1 Ciclo de vida, tombstones e retenção

Os termos não são intercambiáveis:

| Ação | Significado conceitual |
|---|---|
| **Desativar** | Impede ou limita novos usos operacionais, mas mantém entidade, ID, relações e histórico. A carteira desativada já segue esse comportamento. |
| **Arquivar** | Retira uma entidade de fluxos/listas ativos sem declarar que ela deixou de existir. Deve preservar identidade, referências e histórico; critérios de exibição e reativação dependem do tipo. |
| **Excluir logicamente** | Marca explicitamente uma entidade como excluída por evento/tombstone durável, preservando identidade e histórico suficiente para propagação, conflito e prevenção de ressurreição. Só pode ser habilitado depois de aprovado para aquele tipo de entidade. |
| **Excluir fisicamente** | Remove o registro/tombstone do armazenamento. Não é permitido para operações financeiras/partidas e não pode ocorrer para tombstones enquanto dispositivo autorizado ou recuperação válida ainda puder precisar deles. |

Operações financeiras confirmadas e partidas nunca são excluídas fisicamente nem substituídas por tombstones. Correções são operações de reversão ou compensação. Desativar carteira não a exclui: preserva seu ID, referências e histórico. O comportamento local documentado para carteira é desativar; eventual arquivamento ou exclusão lógica exige decisão própria. Entidades mutáveis de planejamento, metas, orçamentos, previsões e cofres precisam de política de ciclo de vida individual; não se presume que sejam excluíveis. Categorias atuais são texto, sem entidade independente para tombstone. IDs de contas derivados de carteira/cofre não podem ser removidos fisicamente enquanto houver partidas que os referenciem.

Quando exclusão lógica de um tipo for aprovada, o tombstone é um evento sincronizável durável com identidade da entidade, versão, identidade do evento, data e `deviceId` de origem. Ele recebe a próxima sequência do dispositivo e entra na outbox atomicamente com a alteração local, sem reutilizar sequência. Push valida autorização, versão e idempotência; ACK só avança pelo prefixo contínuo depois de persistir duravelmente evento, tombstone e deduplicação. Pull propaga o tombstone a todos os dispositivos autorizados e cada cliente grava o evento, estado lógico e cursor local atomicamente. A ausência de entidade numa página/resposta nunca significa exclusão.

Reenvio idêntico é duplicata idempotente. Exclusões concorrentes da mesma entidade podem ser reconhecidas sem duplicar o efeito de estado, preservando os eventos. Exclusão concorrente com edição usa o controle otimista de versão existente: uma mutação baseada em versão desatualizada gera conflito explícito, sem `last-write-wins`. Depois de tombstone aceito, atualização mais antiga não pode recriar a entidade; deve ser rejeitada como obsoleta ou enviada a resolução explícita. Se atualização e exclusão concorrentes chegarem em ordens diferentes, aplica-se a validação serializada por versão, mantendo eventos e conflitos necessários ao histórico.

Dispositivo offline continua autorizado e precisa receber o tombstone antes que ele possa ser coletado. Revogação registra o estado do dispositivo e faz credenciais antigas deixarem de autorizar push/pull; não apaga seus dados locais nem o histórico remoto. Dispositivo revogado, reinstalado ou que perdeu identidade não retoma envio antigo cegamente: requer recuperação/reconciliação explícita, validação da conta e pull da visão autoritativa antes de qualquer proposta local restaurada ser aceita. Uma restauração antiga não pode substituir a versão remota nem desfazer tombstones posteriores. Backups B.2.2 permanecem preservados; sua importação/restauração não muda formato nem é substituto do estado remoto corrente.

Coleta física de tombstones só pode ser considerada quando houver prova verificável de que todo dispositivo ainda autorizado avançou seu cursor de pull além do evento de exclusão, ou foi revogado de modo que credenciais antigas não possam voltar a publicar estado; quando restauração/reingresso de backups antigos for sempre submetida a reconciliação autoritativa; e quando deduplicação e histórico necessários a auditoria/recuperação não dependam mais do tombstone. Dispositivo autorizado que não confirmou recebimento, janela de restauração não definida ou prova incompleta implica manter o tombstone. Não se estabelece prazo arbitrário; política e mecanismo de prova continuam pendentes.

## 3. Modelo remoto proposto

As tabelas são **propostas conceituais** para orientar a decisão de RIC-9.5. Nenhum nome de coluna, tipo SQL, índice, política de retenção ou política RLS abaixo deve ser tratado como aprovado sem validação específica. O escopo aprovado também inclui carteiras e planejamento, mas as cinco tabelas listadas não definem por si só como esses registros mutáveis serão representados. Será necessário decidir se o modelo de eventos/payload os comporta ou se haverá outra representação; nenhuma alternativa está aprovada.

| Tabela | Campos lógicos propostos | Relacionamentos e integridade propostos |
|---|---|---|
| `user_devices` | `device_id`, `user_id`, `label`, `platform`, `created_at`, `last_seen_at`, `revoked_at`, `last_device_sequence` | PK em `device_id`; FK de `user_id` para a identidade autenticada; dispositivo pertence a um usuário; revogação é estado explícito, não exclusão. |
| `sync_events` | `event_id`, `user_id`, `device_id`, `device_sequence`, `contract_version`, `idempotency_key`, `event_type`, `aggregate_id`, `occurred_at`, `received_at`, `payload` | PK em `event_id`; FK composta `(device_id, user_id)` para `user_devices`; unicidade proposta `(device_id, device_sequence)` e `(user_id, idempotency_key)`; eventos aceitos são append-only. |
| `financial_operations` | `operation_id`, `user_id`, `origin_device_id`, `source_event_id`, `operation_type`, `currency`, `amount_cents`, `occurred_at`, `description` e metadados necessários ao domínio | PK em `operation_id`; FK de usuário e dispositivo; FK única para o evento que a criou; valores inteiros; operação financeira imutável. Campos de domínio precisam corresponder ao modelo local sem alterar seu schema nesta etapa documental. |
| `ledger_entries` | `entry_id`, `operation_id`, `user_id`, `account_id`, `currency`, `side`, `amount_cents`, `created_at` | PK em `entry_id`; FK para `financial_operations`; valor positivo em centavos; `side` restrito a débito/crédito; moeda definida. Equilíbrio por operação e moeda exige validação transacional no servidor, pois não é uma restrição simples por linha. |
| `sync_cursors` | `user_id`, `device_id`, `direction`, `cursor_value`, `updated_at` | Tabela conceitual, não aprovada. Pode representar o ACK contínuo de push por dispositivo. O cursor de pull exigido é local ao dispositivo; sua cópia/recibo remoto não está definido. O cursor global de disponibilização do servidor é outro controle. Qualquer valor apresentado pelo cliente deve ser validado e nenhum cursor pode pular eventos não confirmados/aplicados. |

### Índices e restrições candidatos

Como **propostas**, avaliar índices em:

- `sync_events (user_id, device_id, device_sequence)` e `sync_events (user_id, received_at, event_id)`;
- `financial_operations (user_id, occurred_at, operation_id)`;
- `ledger_entries (user_id, operation_id)` e `(user_id, account_id, currency)`;
- `sync_cursors (user_id, device_id, direction)` com unicidade;
- chaves únicas de idempotência e sequência descritas na tabela.

Em todas as tabelas com dados privados, validar a propriedade por usuário no servidor e aplicar RLS. Definições de tipos exatos, particionamento, retenção, limites de lote, restrições adicionais e estratégias de migração estão pendentes.

## 4. Contratos lógicos de API

Os nomes `sync_push`, `sync_pull`, `sync_ack`, `register_device` e `revoke_device` são contratos lógicos solicitados. Transporte (RPC Supabase, função, endpoint HTTP), autenticação de transporte e payloads abaixo são propostas, não decisões aprovadas.

### `register_device`

Registra um dispositivo autenticado para a conta. Deve validar a identidade da sessão, associar o dispositivo ao próprio usuário e ser idempotente para uma repetição da mesma solicitação.

**Requisição ilustrativa:**

```json
{"device_id":"<id-global>","label":"iPhone pessoal","platform":"ios","contract_version":1}
```

**Resposta ilustrativa:**

```json
{"device_id":"<id-global>","status":"active","registered_at":"<UTC>"}
```

Se o dispositivo já estiver revogado, a API não deve reativá-lo silenciosamente. O fluxo para novo registro ou reativação precisa ser definido.

### `sync_push`

Envia eventos locais pendentes em lote. O servidor valida usuário, propriedade do dispositivo, estado não revogado, versão, sequência, idempotência e integridade financeira antes de confirmar cada evento.

**Requisição ilustrativa:**

```json
{"device_id":"<id>","events":[{"event_id":"<id>","device_sequence":42,"contract_version":1,"idempotency_key":"<key>","event_type":"financial_operation.created","aggregate_id":"<id>" ,"payload":{}}]}
```

**Resposta ilustrativa:**

```json
{"accepted":[{"event_id":"<id>","device_sequence":42}],"rejected":[],"acknowledged_through_sequence":42}
```

Push pode devolver rejeições detalhadas por evento, mas o ACK cumulativo só confirma o maior prefixo contínuo persistido para o dispositivo. Eventos posteriores à lacuna não são confirmados até seu preenchimento. Forma exata da resposta e códigos permanecem pendentes.

### `sync_pull`

Obtém eventos pertencentes ao usuário após o cursor de recebimento informado. A leitura é paginada e ordenada de forma estável.

**Requisição ilustrativa:**

```json
{"device_id":"<id>","cursor":"<cursor-opaco-ou-sequencia>","limit":100}
```

**Resposta ilustrativa:**

```json
{"events":[{"event_id":"<id>","device_id":"<origem>","device_sequence":42,"contract_version":1,"event_type":"financial_operation.created","payload":{}}],"next_cursor":"<cursor>","has_more":false}
```

O servidor mantém a ordem global estável de eventos disponíveis. A paginação deve fixar limite superior ou continuação estável. O cliente persiste a página e suas consequências locais junto ao seu cursor, atomicamente; não avança diante de falha.

### `sync_ack`

O ACK de push é devolvido como resultado de `sync_push` e confirma a sequência contínua originada pelo dispositivo. O cursor local de pull é salvo pelo cliente após aplicar duravelmente os eventos; não é o ACK de push. Um `sync_ack` separado para avisar o servidor da aplicação do pull não é necessário para esses dois controles. Se a retenção futura exigir recibo remoto por dispositivo, seu propósito e contrato ficam pendentes; não deve ser confundido com ACK de push.

**Não aprovado como contrato:** eventual recibo remoto de aplicação do pull, caso venha a ser necessário para retenção:

```json
{"device_id":"<id>","applied_event_ids":["<id-1>","<id-2>"],"cursor":"<cursor-recebido>"}
```

```json
{"acknowledged":2,"cursor":"<cursor-confirmado>"}
```

O servidor deve verificar que os eventos pertencem à conta. A repetição deve ser idempotente.

### `revoke_device`

Revoga um dispositivo da própria conta. A revogação deve impedir novos push/pull daquele dispositivo após a efetivação, sem apagar eventos ou dados financeiros já aceitos.

**Requisição ilustrativa:**

```json
{"device_id":"<id>"}
```

**Resposta ilustrativa:**

```json
{"device_id":"<id>","status":"revoked","revoked_at":"<UTC>"}
```

O tratamento de eventos locais ainda não sincronizados no dispositivo revogado e eventual novo registro do aparelho são pontos pendentes.

### Erros lógicos candidatos

Os nomes/códigos seguintes são **propostas** para padronização futura:

| Situação | Código candidato | Comportamento esperado |
|---|---|---|
| Sessão ausente ou inválida | `unauthenticated` | Não acessar dados remotos; manter dados locais. |
| Usuário não é proprietário | `forbidden` | Não revelar nem alterar dados de outra conta. |
| Dispositivo revogado | `device_revoked` | Bloquear sincronização e preservar outbox/local. |
| Versão não suportada | `contract_version_unsupported` | Não descartar evento; informar cliente e manter pendente. |
| Reuso de ID/chave com payload diferente | `idempotency_conflict` | Rejeitar sem sobrescrever o evento aceito. |
| Lacuna ou sequência inválida | `sequence_gap` | Não avançar ACK além do prefixo contínuo; evento posterior pode ser armazenado sem confirmação. |
| Evento inválido ou partidas desequilibradas | `validation_failed` | Rejeitar o evento com motivo específico; preservar cópia local. |
| Limite de lote excedido | `batch_limit_exceeded` | Dividir e reenviar em lotes menores; limite pendente. |
| Falha temporária/indisponibilidade | `temporarily_unavailable` | Manter evento e cursor; permitir retry com backoff a definir. |

## 5. Autenticação e contas

### Requisitos informados

- Conta opcional; o modo local continua disponível sem autenticação.
- Métodos considerados para a primeira versão de conta: e-mail e senha, e Google.
- Apple é evolução futura, não requisito inicial confirmado.
- SMS não faz parte da primeira versão.
- Uma conta pode ter vários dispositivos registrados.
- Dados são privados do usuário; compartilhamento familiar não faz parte desta versão.
- Restauração de dados em dispositivo novo exige confirmação explícita do usuário.

### Pontos que não devem ser presumidos

Provedor de autenticação, fluxo de verificação/recuperação de e-mail, políticas de senha, MFA, sessões, exclusão de conta, importação de dados locais preexistentes e UX para vincular dados locais a uma conta ainda precisam de definição.

## 6. Sincronização multidispositivo

- Push e pull são independentes; a falha de uma direção não deve impedir a retomada da outra.
- Operações financeiras confirmadas são imutáveis. Alterações futuras do domínio devem ser novos eventos/estornos explícitos, nunca edição ou exclusão remota silenciosa.
- Operações simultâneas originadas em dispositivos distintos são preservadas como eventos distintos. Não há regra aprovada de mesclagem de operações financeiras.
- Alterações concorrentes em carteiras, previsões, metas, cofres, orçamentos e categorias relacionadas devem seguir controle otimista por entidade e rejeitar base desatualizada. A política conceitual de tombstones está definida na seção 2.1; entidades elegíveis para exclusão, representação técnica e implementação da UX de resolução continuam pendentes.
- IDs globais e chaves idempotentes evitam duplicação em retries; sequência por dispositivo detecta lacunas e reordenação.
- Pull aplica eventos idempotentemente e só confirma o cursor após commit local bem-sucedido.
- Conflitos de identidade/payload, lacunas, versão desconhecida, dispositivo revogado e inconsistência contábil devem ser apresentados explicitamente; não se escolhe automaticamente “última gravação vence” para operações financeiras.
- Eventos concorrentes de classificação da mesma operação são preservados append-only. O servidor aplica cada alteração serializada contra a classificação anterior informada: se esta não corresponder à projeção corrente, mantém o evento e registra conflito, sem sobrescrever a projeção. A resolução explícita é um novo evento idempotente baseado no valor corrente, com motivo; o evento conflitante original permanece no histórico.
- A sequência por dispositivo preserva a ordem local e impede aplicar evento posterior sobre lacuna. Entre dispositivos, a validação serializada da classificação anterior detecta concorrência; relógios locais não escolhem vencedor. Push/pull repetidos reconhecem a mesma identidade e conteúdo do evento, e evento conflitante preservado pode ser confirmado no transporte sem ser aplicado à projeção até resolução.
- Para carteiras e demais entidades mutáveis, cada atualização declara a versão-base observada. O servidor aceita e avança a versão apenas se a base ainda for corrente; se estiver desatualizada, rejeita a atualização como conflito otimista, preservando o estado atual e mantendo a proposta local disponível para resolução explícita. Não há `last-write-wins`, inclusive quando as alterações são em campos diferentes da mesma entidade.
- Alterações de entidades diferentes usam controles de versão independentes e não conflitam apenas por terem sido criadas ao mesmo tempo. Operações financeiras independentes também permanecem eventos independentes, salvo duplicidade idempotente, inválido ou conflito real de integridade/referência.
- Duplicidade, conflito concorrente e evento inválido são resultados distintos: (a) duplicidade é mesma identidade/chave e conteúdo idêntico, respondida com resultado anterior sem novo efeito; (b) conflito é evento válido baseado em estado anterior obsoleto ou concorrente, preservado/identificado sem sobrescrita; (c) inválido viola contrato, autorização, referência ou integridade e é rejeitado sem aplicação. Reutilizar identidade com conteúdo divergente é evento inválido por violação de integridade, não conflito concorrente.
- Relógio de dispositivo não define precedência. Datas são preservadas como metadado; ordem causal usa sequência por dispositivo e versão-base/referência anterior. Concorrência entre dispositivos é identificada por validação do estado anterior corrente.
- Tombstones de exclusão lógica, quando permitidos para uma entidade, são eventos sequenciados e duráveis. Atualização antiga após exclusão é rejeitada ou resolvida explicitamente; ausência em pull nunca é exclusão. Carteira desativada não é excluída e operações/partidas não recebem tombstones.
- Um dispositivo que volta após longo período mantém seus eventos locais e os envia com identidade e sequência originais. Primeiro atualiza sua visão remota (pull) e então tenta enviar em sequência: eventos independentes válidos podem ser aceitos; classificação com base anterior obsoleta gera conflito explícito; atualização mutável com versão antiga é rejeitada para resolução. Não se apagam nem se reescrevem operações, partidas ou histórico. O relógio antigo não faz o evento prevalecer.

#### Exemplos de política de conflito

1. **Dois dispositivos mudam a classificação da mesma operação:** ambos leram a classificação ausente. Dispositivo A envia `Não classificada → TRABALHO`; dispositivo B envia `Não classificada → PESSOAL`. O servidor preserva os dois eventos. Um pode atualizar a projeção corrente; o outro fica em conflito, sem apagar o primeiro. O usuário resolve com nova alteração que referencia os dois eventos conflitantes e registra a escolha, data e dispositivo.
2. **Dois dispositivos alteram carteiras diferentes:** cada alteração é validada contra a versão da sua própria carteira; ambas são aceitas, ainda que simultâneas. Não há conflito artificial global.
3. **Dois dispositivos alteram a mesma carteira:** ambos leram a versão 12. A envia renomeação e o servidor avança para 13. B envia uma desativação baseada em 12; ela é rejeitada como atualização obsoleta. A mudança atual e a proposta rejeitada são apresentadas para resolução; nenhuma é silenciosamente mesclada ou descartada.
4. **Reenvio após interrupção de rede:** o evento foi recebido e aplicado, mas a confirmação não chegou ao cliente. O reenvio com mesma identidade/chave e conteúdo retorna o resultado anterior sem repetir o efeito. Mesma identidade com conteúdo diferente é rejeitada como violação de integridade.
5. **Dispositivo antigo retorna após várias sincronizações:** sua proposta de carteira baseada na versão 8 encontra a versão corrente 15 e é rejeitada como obsoleta; o usuário compara a versão atual e sua proposta. Eventos financeiros independentes válidos continuam sincronizando. Alterações classificatórias antigas cujo valor anterior já não é corrente viram conflitos explícitos. Nenhum timestamp local sobrepõe o estado mais recente nem remove o histórico antigo.

Uma resolução de conflito de classificação é sempre nova `OPERATION_CLASSIFICATION_CHANGED`, referenciando os eventos conflitantes e registrando a escolha do usuário, data e dispositivo. Conflitos de entidades mutáveis também exigem nova atualização baseada na versão corrente; nunca se resolve por edição destrutiva do histórico financeiro.

### 6.1 Experiência de usuário para resolução de conflitos

#### Princípios e acesso

- A detecção e o registro de conflito ocorrem em segundo plano em relação ao uso normal: não interrompem navegação nem bloqueiam o aplicativo inteiro.
- Mostrar no **Início** um aviso discreto, persistente enquanto houver pendências, com a quantidade de conflitos e acesso à central. A central também pode ser acessada em **Mais**. Resolver depois mantém o conflito e o aviso disponíveis.
- A central lista quantidade pendente, entidade afetada em linguagem comum, data e dispositivos envolvidos. Usar nomes de dispositivo quando conhecidos e um rótulo compreensível quando não houver; não mostrar IDs internos.
- Não exibir JSON, IDs técnicos, sequências, nomes de eventos ou detalhes de transporte na interface comum. Mensagens devem descrever a diferença e a consequência para a pessoa.
- Conflitos não relacionados não impedem o restante do aplicativo. Bloquear somente ação que dependa diretamente de entidade cuja integridade/estado efetivo ainda não possa ser determinado; explicar qual dado precisa ser resolvido e oferecer retorno à central.

#### Fluxo curto

1. **Aviso:** exemplo de texto: “Há 2 alterações para revisar”. Acesso: “Ver conflitos”.
2. **Lista:** cada item resume entidade, data, dispositivos e estado (pendente ou aguardando nova sincronização), com ação “Resolver” e opção “Depois”.
3. **Comparação:** apresentar em linguagem simples o valor anterior, o que cada dispositivo mudou e o resultado de cada escolha disponível. Não usar dados técnicos como explicação.
4. **Prévia:** antes de confirmar, mostrar claramente o resultado escolhido e as consequências conhecidas, sem ainda gravar a resolução.
5. **Confirmação:** a decisão cria evento novo rastreável que referencia os eventos conflitantes e registra escolha, data e dispositivo. Atualização local e outbox são atômicas; os demais dispositivos recebem o evento pela sincronização idempotente.
6. **Revalidação:** imediatamente antes de confirmar, comparar a versão-base ainda corrente. Se outro evento tiver chegado, não aplicar a escolha antiga: manter o conflito aberto, atualizar a comparação e pedir nova confirmação.
7. **Histórico:** conflitos resolvidos continuam acessíveis em histórico com valores comparados, decisão tomada, data, dispositivo e resultado. As versões/eventos rejeitados permanecem preservados; resolver não apaga nem reescreve o histórico.

#### Apresentação por tipo

| Situação | O que a pessoa vê e pode fazer | Regra de integridade |
|---|---|---|
| Classificação Trabalho/Pessoal | “Esta operação estava sem classificação. Neste dispositivo foi marcada como Trabalho; no outro, como Pessoal.” Mostrar a classificação atual e as opções de resultado; prévia indica em qual visão a operação passará a aparecer. A pessoa pode resolver ou deixar para depois. | A confirmação gera nova `OPERATION_CLASSIFICATION_CHANGED` com referência aos eventos conflitantes, escolha, data e dispositivo. O original e os eventos concorrentes permanecem intactos. |
| Nome e identificação da carteira | Mostrar nome/identificação atuais e as alterações propostas lado a lado; permitir escolher um resultado explícito e pré-visualizá-lo. Não combinar campos automaticamente. | Atualização usa a versão corrente e controle otimista; conflito não altera partidas ou IDs da carteira. Política de mascaramento da identificação exibida depende da decisão de privacidade. |
| Carteira desativada contra edição concorrente | Informar que a carteira foi desativada em um dispositivo e editada no outro. Mostrar a edição e o estado desativado. A resolução deve respeitar a condição ativa/inativa e só habilitar escolhas válidas segundo o domínio. | Desativar preserva carteira, identidade e histórico. Edição antiga não reativa a carteira silenciosamente. Reativação e edição de carteira desativada como resultado de resolução ainda exigem regra de domínio; enquanto isso não puder ser determinado, bloquear apenas novas ações que dependam dessa carteira. |
| Exclusão concorrente com edição | Para tipo cuja exclusão lógica tenha sido aprovada, apresentar “Esta entidade foi excluída em um dispositivo e alterada no outro”, mostrando a versão excluída e a proposta de edição. Não oferecer restauração implícita; qualquer restauração só pode ocorrer por fluxo explícito se autorizada para aquele tipo. | Tombstone permanece; atualização antiga não ressuscita entidade. Exclusão/edição concorrentes seguem versão otimista e conflito explícito. Se o ciclo de vida do tipo estiver pendente, não inventar ação de exclusão nem de restauração. |
| Planejamento alterado em dispositivos diferentes | Exibir entidade e campos alterados, valor atual, proposta e consequência conhecida; sem mesclagem automática. Permitir adiar. | Entidades distintas não conflitam artificialmente; a mesma entidade usa versão otimista. Previsões, metas, cofres, orçamentos e categorias só oferecem resoluções compatíveis com as decisões de ciclo de vida já aprovadas; demais ações permanecem indisponíveis/pendentes. |
| Evento duplicado | Não aparece na central nem aumenta a contagem quando identidade e conteúdo forem idênticos. | Idempotência reconhece o evento sem segundo efeito. Identidade reutilizada com conteúdo divergente é inconsistência/evento inválido e segue tratamento de erro de integridade, não escolha comum de conflito. |
| Operações financeiras independentes | Continuam sendo aceitas e usadas normalmente. Não mostrar conflito só por terem origem, horário ou dispositivo diferentes. | Operações confirmadas e partidas são append-only; eventos independentes não se sobrescrevem. Idempotência impede apenas duplicar o mesmo evento. |

#### Disponibilidade e dependências

Adiar é sempre permitido e não representa aceitação de qualquer versão. O conflito permanece pendente e sincronizável. Outras carteiras e áreas que não dependam do dado conflitante continuam disponíveis. Exemplos: conflito no nome de uma carteira não bloqueia o uso de outra; conflito sobre estado ativo de uma carteira bloqueia apenas novas operações que precisem daquela carteira até que seu estado seja seguro.

Para previsões, metas, cofres, orçamentos e categorias, a central não deve apresentar “excluir”, “restaurar” ou qualquer outra resolução de ciclo de vida que ainda não esteja aprovada para a entidade. A tela informa que a ação depende de regra de domínio ainda não definida, preserva as versões e oferece adiamento. A UX não decide se uma operação de domínio é permitida.

Todos os textos acima são exemplos conceituais, não strings finais nem autorização para implementar telas. Modelo visual, acessibilidade detalhada, política de privacidade/mascaramento de identificadores, recuperação após falha local e distinção entre conflito de domínio e evento inválido ainda exigem definição de interface/contrato.
- Interrupções deixam eventos pendentes no outbox e preservam os cursores para retomada posterior.
- A sincronização não depende de tarefas em segundo plano permanentes. Deve poder retomar quando o usuário abre o app e solicita/aciona sincronização com rede disponível.
- Mecanismo exato de agendamento, limites e política de retry permanecem pendentes.

## 7. Segurança e privacidade

### Requisitos informados

- Aplicar RLS às tabelas privadas e validar propriedade do usuário também no servidor/API; RLS não substitui validação de domínio.
- Nenhuma chave administrativa/`service_role` pode ser incluída no PWA.
- Dispositivos podem ser revogados; registrar o estado da revogação e invalidar credenciais antigas para push/pull. Revogação não apaga dados locais nem exclui silenciosamente dados remotos. Retorno com identidade perdida, credencial revogada ou após retenção exige recuperação/reconciliação explícita antes de enviar estado restaurado.
- Preservar os backups criptografados B.2.2, seu formato e sua criptografia.
- Não apagar silenciosamente dados locais ou remotos. Exclusão lógica deve seguir a seção 2.1; exclusão física de tombstones depende de prova de que dispositivos autorizados já observaram a exclusão e de reconciliação segura de restaurações.
- Minimizar dados de dispositivo armazenados; campos de identificação e retenção ainda pendentes. Não definir prazo arbitrário de retenção de tombstones.

Segredos de backend, políticas SQL finais, proteção contra abuso, limites, auditoria, resposta a incidentes e análise de ameaças precisam ser definidos antes de qualquer backend ser construído.

## 8. Plano futuro — RIC-9.5

As etapas abaixo são somente organização futura. **Não estão autorizadas por esta consolidação e não devem ser iniciadas agora.** Toda etapa depende de autorização específica, orçamento não superior a R$ 0,00 e nenhuma contratação/cadastro de pagamento.

| Etapa | Escopo futuro | Saída necessária antes de avançar |
|---|---|---|
| RIC-9.5.1 — Preparação do backend | Avaliar viabilidade e detalhar representação remota de todo o escopo já aprovado, schema, RLS, limites e políticas. Configurar ambiente somente se houver opção gratuita aprovada. | Decisões de representação, provedor/configuração sem custo e aprovação do modelo remoto. Sem criar infraestrutura nesta consolidação. |
| RIC-9.5.2 — Autenticação | Implementar conta opcional com os provedores aprovados (e-mail/senha e Google conforme requisito informado). | Decisões de verificação, recuperação, sessão, vinculação e privacidade; modo local deve continuar funcional. |
| RIC-9.5.3 — Sincronização inicial | Implementar registro de dispositivo, eventos para operações e estado mutável aprovado, push/pull, idempotência, cursores, ACK e retomada. | Contrato versionado e aprovado para todos os grupos sincronizados, validações contábeis e de relações e estratégia de rollout/compatibilidade. |
| RIC-9.5.4 — Restauração e multidispositivo | Implementar confirmação explícita, restauração em dispositivo novo, pull inicial e revogação, usando a UX de conflitos especificada. | Fluxos de dados locais existentes, dispositivo revogado e prevenção de sobrescrita ainda precisam de implementação. |
| RIC-9.5.5 — Validação de segurança e consistência | Validar RLS, propriedade, isolamento entre usuários, idempotência, integridade financeira e recuperação após falhas. | Plano de testes e critérios de aceite aprovados; nenhuma declaração de segurança sem evidência. |

## Pontos pendentes de definição

1. Disponibilizar os textos aprovados de RIC-9.1 a RIC-9.4. Esta consolidação não os encontrou no repositório; revisar este documento contra as fontes antes de usá-lo como especificação final.
2. Algoritmos e formato dos identificadores globais, chaves idempotentes, hash/canonicalização e geração segura da identidade persistente do dispositivo.
3. Schema SQL final: tipos, nulabilidade, chaves, índices, restrições, dados de payload, retenção, migrações e limites de tamanho/lote.
4. Codificação concreta de ACK contínuo, sequência e cursores de pull; limites superiores/continuação estável, paginação e eventual recibo remoto de pull (`sync_ack`), se necessário para retenção.
5. Política de retenção e duração da deduplicação compatível com retries e restaurações; política de retry/backoff e limites de lote.
6. Mapeamento técnico completo para o escopo já aprovado — operações/partidas, carteiras, previsões, metas, cofres, orçamentos e categorias — incluindo contas, estornos, metadados e consistência por moeda. A inclusão desses grupos e a resolução local dinâmica das identidades de conta estão aprovadas; a representação remota fiel e sua validação continuam pendentes.
7. Transporte e envelopes efetivos das APIs, autenticação, códigos de erro e limites de taxa.
8. Ciclo de vida de conta e dispositivos: vincular dados locais, desregistrar, revogar, reativar e lidar com outbox pendente.
9. Fluxos de verificação/recuperação de e-mail, Google, sessões, exclusão de conta e evolução Apple.
10. Momento/UX de sincronização e confirmação para restaurar dados em novo dispositivo; tratamento de dados locais existentes sem sobrescrita.
11. Implementação de RLS, autorização no servidor e requisitos de segurança/privacidade que dependam do provedor escolhido. As regras conceituais de validação do cliente/servidor, retenção de histórico e deduplicação constam da seção 2; os prazos e mecanismos concretos continuam pendentes.
12. Viabilidade do provedor dentro do orçamento de R$ 0,00. Nenhuma infraestrutura ou conta deve ser criada até decisão explícita.
13. Implementação do atributo da operação e do evento conceitual `OPERATION_CLASSIFICATION_CHANGED`: definir payload versionado e representação compatível com ledger local e backup schema 4, sem alterar os requisitos aprovados de concorrência, reconstrução, idempotência e herança descritos em `RIC-CLASSIFICACAO-OPERACOES.md`.
14. Política entidade a entidade para permitir encerramento, arquivamento ou exclusão lógica de previsões, metas, cofres e orçamentos; ciclo de vida de categorias textuais e efeito sobre referências existentes.
15. Mecanismo de prova dos cursores de pull de todos os dispositivos autorizados, recuperação de dispositivo antigo/restaurado e condições concretas para coleta física segura de tombstones. Sem prova, tombstones permanecem retidos.

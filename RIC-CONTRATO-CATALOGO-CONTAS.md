# RIC — Contrato do catálogo de contas

**Finalidade:** especificar os requisitos de identidade, apresentação e validação do catálogo de contas do RIC para orientar trabalho futuro. Este documento é documental: não cria catálogo, schema, migration, API ou serviço.

## Como ler esta especificação

- **Decisão aprovada pelo usuário:** regra de produto explicitamente aprovada; não implica que já esteja implementada.
- **Fato encontrado no código/documentação:** estrutura ou comportamento observado.
- **Proposta:** forma técnica recomendada para satisfazer as decisões, sujeita a aprovação quando indicado.
- **Pendente:** escolha que não pode ser inferida dos dados existentes ou das decisões aprovadas.

O catálogo não transforma o RIC em sistema contábil formal. Nesta etapa, a resolução é dinâmica e não há persistência própria do catálogo. Os nomes de atributos deste documento são conceituais, não nomes de coluna ou contrato de API aprovado.

## 1. Finalidade e limites

### 1.1 O que o catálogo faz

**Contrato aprovado para esta etapa:** resolver dinamicamente as identidades conhecidas e seus dados de apresentação a partir das constantes e entidades carteira/cofre existentes; validar referências para novas operações; e preservar IDs históricos desconhecidos como referências não classificadas. Não manter metadados próprios de conta nesta etapa.

### 1.2 O que o catálogo não faz

- Não armazena saldo, valor disponível, reserva acumulada ou resultado.
- Não recalcula, corrige, reclassifica ou reescreve partidas históricas.
- Não substitui o ledger, as partidas ou o `accountId` gravado nelas.
- Não usa descrição, nome, categoria ou identificador bancário como identidade.
- Não é, por si só, plano de contas formal nem declaração de natureza patrimonial completa.

**Decisão aprovada:** o ledger é a única fonte da verdade dos valores. Qualquer saldo ou visão financeira continua derivado das partidas. Metadados do catálogo não podem participar como valores alternativos nem alterar o cálculo histórico.

### 1.3 Conceitos separados

| Conceito | Significado no contrato |
|---|---|
| Identidade | Chave canônica literal usada em `accountId` das partidas. É estável e não depende de rótulo. |
| Descrição/apresentação | Nome e texto explicativo que ajudam a pessoa a reconhecer a conta. Podem mudar sem alterar identidade. |
| Classificação | Tipo técnico ou agrupamento de produto usado para validar e produzir visões. Não é saldo e não constitui automaticamente natureza contábil formal. |
| Saldo | Resultado derivado de partidas do ledger conforme regra da visão; nunca um campo autoritativo do catálogo. |

## 2. Identidade

### 2.1 Identificador canônico

**Decisão aprovada pelo usuário:** os identificadores históricos são canônicos e não podem ser renomeados nem substituídos. O valor literal guardado em cada `accountId` deve continuar resolvível, inclusive em partidas antigas, reversões e backups.

Identificadores conhecidos:

- Conta livre de carteira: `wallet:<walletId>`.
- Conta reservada de carteira: `reserve:<walletId>`.
- Conta de cofre: `safe:<safeId>`.
- IDs internos reservados: `income`, `expenses`, `opening-equity`, `balance-adjustment-equity`.

Os quatro IDs internos são reservados e não podem ser reutilizados para outro significado. As contas de abertura e ajuste conservam seus IDs e papel operacional conhecido, sem que o catálogo lhes atribua natureza patrimonial definitiva.

### 2.2 Regras de estabilidade e geração

- A identidade de uma carteira é seu `walletId`; a identidade do cofre é seu `safeId`. **Decisão aprovada:** carteiras e cofres novos usam UUID v4 em suas identidades próprias. A composição da conta usa o prefixo e o ID da entidade, sem gerar um segundo ID independente para a conta.
- O `accountId` derivado é formado pelo prefixo reservado e pelo ID exato da entidade. Não se converte caixa, não se normaliza, não se traduz nem se substitui o ID histórico.
- IDs fixos das carteiras padrão existentes permanecem intactos. Nome novo ou edição de nome não cria nova identidade.
- A mesma entidade sincronizada deve manter o mesmo ID em todos os dispositivos. Duas entidades criadas independentemente recebem identidades distintas, ainda que seus nomes coincidam.
- Identificadores de conta devem ser únicos no espaço de IDs canônicos. A geração de novas entidades e a reserva de namespaces devem impedir colisão entre valores derivados e IDs internos.
- Não utilizar nome, descrição, categoria, `identifier` de carteira, posição em lista ou semelhança textual como chave ou mecanismo de reconciliação.

**Fato encontrado:** a implementação atual usa IDs fixos `wallet-cash`, `wallet-bb`, `wallet-nubank`, `wallet-other` nas carteiras padrão e UUID v4 para carteiras e cofres criados pelo usuário. As contas são strings derivadas ou constantes; não há ID UUID próprio por conta.

### 2.3 Preservação de IDs desconhecidos

**Decisão aprovada:** IDs históricos desconhecidos continuam preservados e resolvíveis. Devem ser tratados como chaves opacas: armazenar e devolver exatamente o texto original e manter suas partidas. Ausência de metadados não autoriza descarte, substituição ou correspondência automática por nome.

Uma conta desconhecida pode receber estado de apresentação “não classificada” (proposta) e uma descrição de contingência que indique o ID literal ou outro rótulo neutro. Não se deve atribuir seu significado com base apenas em palavras do ID.

## 3. Tipos de conta e referências

| Grupo | Identificador canônico | Relação/uso conhecido | Limite da classificação |
|---|---|---|---|
| Carteira — saldo livre | `wallet:<walletId>` | Pertence à carteira identificada por `walletId`. | Papel operacional conhecido; natureza formal não decorre do prefixo isoladamente. |
| Reserva de carteira | `reserve:<walletId>` | Pertence à mesma carteira que a conta livre correspondente. | Valor segregado do livre segundo a semântica aprovada; não é uma conta de resultado. |
| Cofre | `safe:<safeId>` | Pertence ao cofre; o cofre pode relacionar-se a carteira e meta. | Identidade própria do cofre; não se funde com reserva de carteira. |
| Resultado de receita | `income` | Contrapartida usada em operações de receita e seus estornos. | Papel operacional conhecido. |
| Resultado de despesa | `expenses` | Contrapartida usada em operações de despesa e seus estornos. | Papel operacional conhecido. |
| Contrapartida de abertura | `opening-equity` | Contrapartida do registro de posição inicial. | Natureza patrimonial formal pendente. Não é receita operacional. |
| Contrapartida de ajuste | `balance-adjustment-equity` | Contrapartida de conciliação/correção de posição. | Natureza patrimonial formal pendente. Não é receita ou despesa operacional. |
| Legada desconhecida | Texto histórico literal | Partida pode referenciá-la, mesmo sem entidade/metadado conhecido. | Não inferir tipo/natureza; preservar e permitir leitura histórica. |

O catálogo pode classificar contas conhecidas por papel operacional, mas não deve afirmar que o RIC fornece balanço patrimonial ou demonstrações contábeis completas. Para `opening-equity` e `balance-adjustment-equity`, classificação formal permanece vazia ou explicitamente pendente.

## 4. Atributos do catálogo

Os atributos abaixo são **conceitos de apresentação e validação**, não um schema aprovado nem campos a persistir nesta etapa. O catálogo não terá store própria, tabela, extensão de `sync_state` ou migration agora. A resolução dinâmica usa os IDs internos conhecidos, as entidades carteira/cofre existentes e referências históricas desconhecidas. Metadados que não possam ser derivados dessas fontes permanecem fora do catálogo até decisão futura.

### 4.1 Atributos conceituais mínimos

| Conceito | Regra de resolução nesta etapa |
|---|---|---|
| Identificador canônico (`id`) | Sempre é o texto literal usado na partida. Não é gravado em registro de catálogo separado. |
| Tipo técnico | Derivado de constante interna ou da entidade carteira/cofre resolvida. IDs legados desconhecidos não recebem tipo inferido. |
| Estado | Derivado da entidade relacionada conforme a seção 5; não há estado independente persistido para a conta. |
| Origem | Reconhecida pelo caminho de resolução; não se persiste nesta etapa. |
| Nome de exibição | Derivado da carteira/cofre ou constante interna quando disponível; nome não serve para resolver identidade. |

### 4.2 Atributos opcionais para decisão futura

| Conceito opcional futuro | Uso possível | Observação |
|---|---|---|
| Descrição | Explicação/contexto de apresentação | Não existe metadado de catálogo persistido nesta etapa. |
| Referência pai (`walletId`/`safeId`) | Relacionar conta derivada à entidade | Derivada do ID da conta e resolvida contra a entidade atual. |
| Datas de criação/atualização | Auditoria de metadados | Datas existentes pertencem às entidades carteira/cofre; não são copiadas para registro de conta. |
| Classificação | Tipo operacional e, se aprovado, natureza contábil | Não derivar natureza formal para abertura/ajuste nem inferir classificação de ID desconhecido. |
| Propriedade/versão de origem | Futuro isolamento e evolução remota | Sem representação nesta etapa; contrato de sincronização futuro. |

### 4.3 Classificações e hierarquia

- É útil separar tipo técnico (por exemplo, conta derivada de carteira) de classificação funcional/financeira (por exemplo, livre ou segregada). Isso é proposta de modelagem, não enumeração aprovada.
- A natureza formal de `opening-equity` e `balance-adjustment-equity` permanece pendente.
- A classificação das operações entre Trabalho e Pessoal também permanece pendente. Como essa dimensão pertence às operações/visões e não identifica uma conta, não se deve deduzi-la automaticamente do catálogo, nome da carteira ou nome da conta.
- Não foi aprovada hierarquia de contas, plano de contas formal, parent account genérico ou códigos contábeis. Não introduzi-los sem justificar benefício e compatibilidade.
- Não definir saldo normal ou moeda a partir do nome/ID. Se tais atributos forem necessários, sua semântica precisa de decisão separada.

## 5. Ciclo de vida

### Criação

Uma nova carteira ou cofre recebe sua identidade UUID v4 própria conforme decisão aprovada; a conta correspondente é resolvida dinamicamente desse ID. Não se materializa um registro de conta. Contas internas são reconhecidas por constantes fixas e IDs reservados não podem ser reutilizados.

### Alteração descritiva

Nome e descrição podem ser editados sem alterar `id`, partidas ou saldos. Alterar metadados não é renomear a identidade. Nome repetido é permitido se o produto assim determinar; não é colisão de identidade.

### Ativação e desativação

**Decisão aprovada:** não há estado independente de conta. O estado é derivado da entidade: conta livre e reserva usam o estado da carteira; conta de cofre usa o estado do cofre quando esse estado existir e estiver definido no domínio; contas internas seguem seu estado fixo no produto. Não criar persistência de estado para conta nesta etapa.

Desativar a entidade relacionada mantém sua identidade e partidas. Carteira inativa permanece no histórico e no total sob controle, mas não está disponível para novas movimentações. Reativação exige ação explícita. Ausência de estado na entidade não significa exclusão nem autorização automática de escrita; a operação deve ser impedida até que a referência e sua elegibilidade sejam determinadas.

### Substituição e fusão

**Decisão aprovada:** preservar todos os IDs antigos; aliases, redirecionamentos e merge/fusão estão fora do escopo e não serão implementados nesta etapa. Não redirecionar lançamentos históricos. Qualquer substituição futura exige decisão explícita e ação rastreável, mantendo as referências históricas originais. Exclusão física de uma identidade referenciada não pode apagar a capacidade de resolver seu histórico.

## 6. Validação

### Referências conhecidas

1. Comparar IDs internos por igualdade literal com a lista reservada. Não aceitar que usuário renomeie ou redefina seu significado.
2. Para `wallet:<walletId>` e `reserve:<walletId>`, resolver o ID de carteira correspondente; para `safe:<safeId>`, resolver o cofre correspondente. Validar o padrão e a existência da entidade para novas operações, sem reescrever o valor recebido.
3. Verificar estado ativo/elegibilidade da entidade relacionada antes de permitir novas movimentações. A validação de escrita não pode impedir leitura, projeção, exportação ou estorno histórico legítimo.
4. Preservar regras existentes do ledger: valores em centavos inteiros, partidas balanceadas por moeda, atomicidade e vínculo de estorno. Catálogo não altera essas regras.

### Referências desconhecidas e dados antigos

- Aceitar e conservar referências históricas desconhecidas para leitura/importação compatível; sinalizar como não classificadas em vez de descartá-las.
- Não permitir que a ausência de catálogo seja interpretada como saldo zero, conta apagada ou autorização para criar outra conta por nome.
- IDs desconhecidos não podem ser usados automaticamente em novas operações. Se uma nova escrita precisar dessa referência, exigir cadastro explícito da referência e validação da origem/relação antes de permitir a operação. O cadastro não atribui natureza ou classificação inferida e não cria conta por nome, descrição ou semelhança textual.
- Não rejeitar um backup compatível ou o ledger inteiro apenas porque uma partida antiga aponta para conta sem metadados.

**Fluxo obrigatório para escrita com referência desconhecida:** (1) interromper a criação da operação; (2) solicitar ao usuário o cadastro explícito da referência para essa finalidade; (3) confirmar a origem e a relação que autorizariam seu uso; (4) manter o ID literal, sem correspondência por nome ou criação automática; (5) só então permitir nova operação conforme validações do ledger. Se origem/relação não puder ser validada, a escrita permanece bloqueada. Esse cadastro não cria registro persistente no catálogo nesta etapa; mecanismo e interface de validação serão definidos na implementação futura.

### Isolamento do cálculo financeiro

Identidade e metadados do catálogo apenas resolvem e classificam referências. Cálculos de saldo continuam lendo partidas do ledger; mudar nome, tipo de apresentação ou estado não altera valores, lados, moeda ou associação das partidas. Uma classificação nova não pode reclassificar retroativamente o resultado nem ocultar o histórico.

## 7. Requisitos para sincronização futura

Esta seção estabelece requisitos para o catálogo, sem fixar envelope de eventos, APIs, tabelas ou estratégia de conflito.

- Cada conta sincronizada deve manter a mesma identidade canônica literal em todos os dispositivos ligados ao mesmo usuário; metadados não devem ser reconciliados por nome.
- O futuro serviço precisa validar propriedade do usuário no servidor. O vínculo de propriedade deve ser confiável e não depender de `ownerUserId` arbitrário fornecido pelo cliente. Os detalhes de identidade/autorização continuam sujeitos ao contrato geral de sincronização.
- Criação e alteração descritiva precisam ser representáveis como mudanças de metadados, separadas da identidade e do ledger. Não foi decidido se os dispositivos sincronizarão estado materializado, eventos ou ambos.
- Desativação deve propagar preservando a identidade e o histórico; eventual exclusão lógica não pode apagar silenciosamente metadados necessários à resolução de referências existentes.
- Criações de entidade e partidas podem chegar fora de ordem. Atraso na chegada de uma carteira/cofre não deve fazer um ID derivado virar outra conta nem provocar descarte irreversível da partida; deve haver estado pendente/retry ou resolução equivalente, a definir.
- Alterações concorrentes de nome/descrição/estado precisam de tratamento explícito. Não está aprovada resolução automática “última gravação vence”.
- IDs iguais com conteúdo/entidade incompatíveis são conflito de integridade, não motivo para mesclar por nome.
- Não há aliases, redirecionamentos ou merge de contas no escopo aprovado. Uma futura substituição depende de decisão explícita, ação rastreável e preservação das referências históricas originais.
- Revogação, conta sem catálogo local, restauração e dispositivo novo devem preservar referências financeiras locais sem exigir conectividade para abrir o RIC.

Não são definidos aqui `sync_events`, cursores, ACK, nomes de API, payload, versão de contrato ou política completa de conflito. Esses contratos permanecem sujeitos à arquitetura de sincronização e a decisões futuras.

## 8. Compatibilidade

### IndexedDB versão 4

**Decisão aprovada:** nesta etapa não há persistência própria do catálogo: não criar store, tabela, extensão de `sync_state` ou migration. IDs internos são resolvidos por constantes; contas de carteira/reserva e cofre são resolvidas dinamicamente pelas entidades existentes; IDs desconhecidos permanecem referências históricas opacas. Essa resolução dinâmica evita alterar IndexedDB versão 4 nesta etapa.

### Backup schema 4 e backups antigos

**Fato:** snapshot schema 4 serializa `accountId` textual nas partidas, não exporta catálogo separado e valida literalidade das referências em relações como estornos. O fluxo de backup B.2.2 e sua criptografia devem permanecer preservados.

Backups antigos sem catálogo continuam válidos: ao importar, as contas podem ser resolvidas pelas identidades conhecidas ou mantidas como desconhecidas/legadas. A ausência de metadados não justifica alterar ID, inventar correspondência por nome ou excluir uma partida. A resolução dinâmica evita alterar backup schema 4 nesta etapa; qualquer metadado adicional futuro exige compatibilidade aditiva.

**Nenhuma migration, alteração de IndexedDB ou mudança de backup é realizada nesta etapa documental.**

## 9. Exemplos

Os exemplos abaixo mostram uma **visão resolvida conceitual**, não registros a persistir. Os nomes de exibição são ilustrativos. Os IDs de carteiras padrão são reais do código; UUIDs e conta legada com sufixos de exemplo são dados sintéticos. Não implicam classificação formal ou persistência atual de catálogo.

### 9.1 Carteira padrão

```yaml
id: wallet:wallet-cash
technicalType: carteira_saldo_livre  # rótulo conceitual proposto
displayName: Dinheiro
origin: carteira_padrao              # conceito proposto
status: active                       # reflete estado da entidade, se resolvido
```

`wallet-cash` é o ID fixo da entidade carteira padrão; `wallet:wallet-cash` é o ID da conta nas partidas. O nome é apresentação, não identidade.

### 9.2 Carteira personalizada

```yaml
walletId: 550e8400-e29b-41d4-a716-446655440000
account:
  id: wallet:550e8400-e29b-41d4-a716-446655440000
  technicalType: carteira_saldo_livre  # conceito proposto
  displayName: Conta do dia a dia
```

O UUID v4 de exemplo é sintético. Conta e carteira compartilham a identidade da entidade por composição; não há UUID adicional de conta.

### 9.3 Conta de reserva

```yaml
id: reserve:wallet-cash
technicalType: reserva_carteira       # conceito proposto
walletId: wallet-cash
displayName: Reserva — Dinheiro
```

É uma identidade diferente da conta livre da mesma carteira e não representa despesa.

### 9.4 Conta de cofre

```yaml
safeId: 7d444840-9dc0-4a1c-9f8b-7e3a31f0ab12
account:
  id: safe:7d444840-9dc0-4a1c-9f8b-7e3a31f0ab12
  technicalType: cofre                   # conceito proposto
  displayName: Viagem
```

UUID sintético. O cofre pode apontar para carteira e meta; seu ID não se confunde com `reserve:<walletId>`.

### 9.5 Conta interna

```yaml
id: opening-equity
technicalType: contrapartida_abertura    # papel operacional, rótulo conceitual
displayName: Posição inicial
formalNature: null                       # permanece pendente
```

O exemplo preserva o ID real e não conclui que “equity” no texto do ID determine natureza patrimonial formal.

### 9.6 Conta histórica desconhecida

```yaml
id: legado-conta-xyz
technicalType: unknown                   # tratamento proposto
origin: observed_in_legacy_entry          # conceito proposto
displayName: null
```

O texto é um exemplo sintético, não uma conta que se afirma existir no banco atual. A implementação deve preservar qualquer ID real desconhecido literalmente, manter suas partidas e permitir diagnóstico sem inferir seu significado.

## 10. Decisões pendentes de definição

As decisões seguintes não foram aprovadas e não devem ser tratadas como requisitos fechados. As quatro decisões de persistência dinâmica, estado derivado, novas escritas com IDs desconhecidos e ausência de merge/aliases foram aprovadas e não são pendências. Recomendações nesta tabela não alteram esse estado.

| Decisão pendente | Alternativas consideradas | Impacto | Recomendação (não aprovada) |
|---|---|---|---|
| Semântica formal e saldo normal das contas | Manter apenas papéis operacionais; adicionar natureza contábil explícita; definir saldo normal por tipo. | Natureza altera apresentação e interpretação; mudança retroativa pode mudar relatórios históricos. `opening-equity` e `balance-adjustment-equity` não podem ser classificados por nome. | Manter natureza formal ausente para as contas pendentes; versionar qualquer classificação aprovada e não recalcular o ledger. |
| Metadados e representação futura para sincronização | Sincronizar apenas entidades pai e IDs derivados; sincronizar metadados de conta; representar como eventos ou estado materializado. | Sem contrato, dispositivos podem divergir em atributos não derivados; eventos e payloads têm impacto no modelo remoto. | Manter resolução local dinâmica; incluir no contrato remoto somente metadados aprovados e necessários, sem persistir catálogo local nesta etapa. |
| Critérios detalhados de validação da origem/referência desconhecida | Confirmar vínculo com entidade; validar proveniência por fluxo de importação; permitir cadastro manual restrito. | Validação insuficiente pode vincular partidas a conta errada; bloqueio excessivo pode impedir operações legítimas com dados legados. | Exigir cadastro explícito e validação antes da escrita, conforme aprovado; definir critérios de UX e evidência de origem quando desenhar essa funcionalidade. |
| Classificação Trabalho/Pessoal | Classificar conta/carteira; classificar cada operação; classificar por partição ou outra dimensão aprovada. | Uma carteira pode ser usada em contextos distintos; classificação por conta pode atribuir incorretamente o histórico. A sincronização e relatórios podem divergir. | Não colocar essa dimensão no catálogo de contas sem decisão; definir o eixo no domínio de operações, pois é nelas que o contexto pode variar. |
| Propriedade e compartilhamento do catálogo remoto | Um catálogo por usuário; entidades vinculadas a dispositivo e usuário; compartilhamento futuro controlado. | Afeta autorização, isolamento e identidade quando operação é restaurada ou usuário troca. Compartilhamento familiar não está no escopo atual. | Manter dados privados por usuário conforme arquitetura e deixar compartilhamento fora deste contrato até decisão própria. |

As decisões aprovadas que **não** estão pendentes incluem: IDs históricos literais canônicos; padrões `wallet:`, `reserve:` e `safe:`; quatro IDs internos reservados; UUID v4 para novas carteiras/cofres; resolução dinâmica sem persistência própria nesta etapa; estado derivado; preservação literal de desconhecidos e bloqueio de novas escritas até cadastro explícito e validação; ausência de correspondência por nome, aliases e merge; preservação de identidades desativadas; nenhuma reescrita histórica; ledger como fonte única de valores; natureza de abertura/ajuste pendente; classificação Trabalho/Pessoal pendente; RIC não apresentado como contabilidade formal.

## Referências documentais

- `AGENTS.md` e `README.md`.
- `RIC-MODELO-IDENTIDADE-CONTAS.md`.
- `RIC-SEMANTICA-CONTABIL-SALDOS.md`.
- `RIC-MAPEAMENTO-LEDGER-SINCRONIZACAO.md`.
- `RIC-ARQUITETURA-SINCRONIZACAO.md`.

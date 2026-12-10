# RIC — Contrato técnico consolidado de sincronização

**Estado:** consolidação documental de decisões já aprovadas, recomendações técnicas para completá-las e pendências que impedem partes da implementação. Não constitui autorização para criar backend, conta, projeto remoto, serviço ou infraestrutura. O orçamento documentado para sincronização é R$ 0,00.

## 1. Como interpretar este contrato

Cada tópico separa:

- **Aprovado:** requisito explícito já registrado; não deve ser reaberto neste contrato.
- **Recomendação:** regra técnica proposta para tornar o requisito implementável, ainda sem força de decisão de produto.
- **Bloqueador:** escolha ou informação faltante que impede implementar com segurança o escopo ou a capacidade indicada. Uma recomendação não elimina um bloqueador sem aprovação quando ela envolve escolha de produto, privacidade ou infraestrutura.

Este documento resume as interfaces entre os contratos existentes. Para detalhes de domínio, prevalecem [arquitetura de sincronização](RIC-ARQUITETURA-SINCRONIZACAO.md), [mapeamento do ledger](RIC-MAPEAMENTO-LEDGER-SINCRONIZACAO.md), [identidade de contas](RIC-MODELO-IDENTIDADE-CONTAS.md), [semântica contábil e saldos](RIC-SEMANTICA-CONTABIL-SALDOS.md), [catálogo de contas](RIC-CONTRATO-CATALOGO-CONTAS.md) e [classificação das operações](RIC-CLASSIFICACAO-OPERACOES.md). Em caso de diferença entre proposta ilustrativa e decisão aprovada, prevalece a decisão aprovada descrita no respectivo documento de domínio.

## 2. Arquitetura e fronteira de confiança

**Aprovado**

- O RIC é local-first: funciona sem conta e sem conectividade; sincronização é complementar e opcional.
- IndexedDB e o ledger local são a fonte operacional local; partidas continuam sendo a única fonte dos valores financeiros e saldos são derivados delas.
- A indisponibilidade, falha ou revogação do serviço remoto não apaga, bloqueia nem desfaz dados locais.
- O escopo funcional aprovado para eventual sincronização inclui operações/partidas, classificação, carteiras e metadados, previsões a pagar/receber, metas, cofres e orçamentos/categorias relacionadas. Preferências de interface, credenciais e segredos de backup não passam automaticamente a integrar esse escopo.
- Não há autorização para ativar Supabase ou qualquer outra infraestrutura. Supabase/PostgreSQL são opções documentadas, não decisões de provedor.

**Recomendação técnica**

Manter comandos financeiros locais transacionais e desacoplados da rede. Push e pull são processos independentes, iniciados quando houver conectividade, sem exigir execução permanente em segundo plano. O servidor armazena e distribui eventos/estado sincronizado; não se torna fonte autoritativa de saldos.

**Bloqueador**

Provedor, autenticação, vínculo entre dados locais existentes e uma conta, autorização de dispositivos e viabilidade operacional dentro do orçamento permanecem sem decisão. Isso bloqueia ativar sincronização remota, mas não altera o funcionamento local aprovado.

## 3. Identidade do dispositivo, sequência e envelope

**Aprovado**

- Cada dispositivo sincronizante tem identidade estável e sequência persistente, crescente e independente.
- Atribuir sequência ocorre na mesma transação que grava a alteração local e sua outbox. Número atribuído não é reutilizado. Se o estado de sequência se perder, a instalação recebe nova identidade; não reinicia a sequência antiga.
- A ordem causal obrigatória é por dispositivo. Não se inventa ordem cronológica entre dispositivos comparando sequências ou relógios.
- Eventos usam identidade/idempotência e versão explícita do contrato. O envelope conceitual inclui identidade do evento, usuário, dispositivo, sequência, chave idempotente, tipo, entidade agregada, data e payload, mas os nomes e a forma exibidos nos documentos de arquitetura são exemplos, não schema aprovado.

**Recomendação técnica**

Tratar o envelope como registro imutável: retries repetem exatamente identidade, sequência, versão e payload originais. Separar data declarada pelo dispositivo de ordem de aceitação/entrega do servidor; relógio do cliente não estabelece precedência. Mudança incompatível deve usar versão de contrato identificável, com comportamento explícito de cliente/servidor para versões não suportadas.

**Bloqueador**

Falta aprovar a codificação concreta do envelope/payload, algoritmo e namespace de IDs, canonicalização/fingerprint, política de evolução de versão e registro/recuperação da identidade persistente. Sem isso, não há wire contract interoperável nem bootstrap seguro para instalações existentes.

## 4. Push, ACK, pull e cursores

**Aprovado**

- Push envia eventos pendentes em sequência crescente por dispositivo. O servidor valida identidade/autorização, sequência, versão, idempotência e integridade; só confirma após persistência durável do evento e dos dados de deduplicação.
- ACK de push é o maior prefixo contínuo de sequências daquele dispositivo confirmado duravelmente. Uma lacuna impede avançar além dela; eventos posteriores podem aguardar, sem confirmação fora de ordem. O dispositivo confirma localmente somente o que o ACK cobre.
- Pull tem cursor global crescente de disponibilização no servidor e cursor de recebimento próprio por dispositivo. Paginação precisa ser estável, com limite superior ou continuação estável.
- Aplicar localmente todos os eventos da página, seus efeitos e o cursor é uma unidade durável. Falha deixa o cursor anterior; retomada repete a página e depende de idempotência.
- ACK confirma recepção no servidor de eventos originados pelo dispositivo. Cursor confirma aplicação local de eventos originados no servidor. Um não substitui o outro; nenhum significa que outros dispositivos receberam dados.
- Cursor ou ACK apresentado por cliente precisa ser validado; nenhum cursor pode saltar lacunas.

**Recomendação técnica**

Definir tokens de cursor como valores opacos ao cliente, vinculados a usuário/dispositivo/direção e a uma leitura estável. A resposta de push deve comunicar confirmações/rejeições separadamente do ACK cumulativo. Um eventual recibo remoto de aplicação do pull só deve ser introduzido se a política de retenção precisar dele, com semântica distinta do ACK de push.

**Bloqueador**

Formatos e limites de lotes, codificação/expiração dos cursores, paginação, códigos de rejeição, transações remotas e necessidade eventual de recibo de pull não estão fechados. A semântica está aprovada, mas a implementação interoperável desses controles não está.

## 5. Idempotência, deduplicação e validade de evento

**Aprovado**

- Retry do mesmo evento preserva `eventId`, `deviceId`, sequência e payload. A mesma identidade e conteúdo já aceitos são duplicata idempotente, sem novo efeito financeiro.
- O mesmo `eventId` ou chave de idempotência com payload diferente é inconsistência e deve ser rejeitado; não é duplicata válida.
- Duplicidade, conflito concorrente e evento inválido são situações distintas. Evento inválido não pode ser aplicado parcialmente; rejeição não autoriza apagar a cópia local pendente nem o histórico financeiro.
- Registros de deduplicação sobrevivem ao período em que retry ou restauração ainda puder reenviar o evento.

**Recomendação técnica**

Deduplicar pelo identificador global do evento e pela sequência única dentro do dispositivo, verificando igualdade do conteúdo imutável. Validar o evento completo e as restrições cruzadas antes de confirmar qualquer efeito; persistir dados e deduplicação na mesma unidade durável.

**Bloqueador**

Identificadores globais, chave idempotente remota, canonicalização/comparação do payload e horizonte de deduplicação compatível com restaurações ainda não foram definidos. O horizonte é especialmente necessário antes de qualquer coleta física de registros de deduplicação.

## 6. Operações financeiras, partidas e contas

**Aprovado**

- Operações confirmadas e partidas são append-only e imutáveis. Correções financeiras são operações compensatórias ou reversões; não se apagam nem se reescrevem lançamentos.
- Partidas preservam identidade, conta textual, moeda, lado, valor inteiro em centavos e vínculo com a operação. Cada operação precisa balancear débitos e créditos por moeda.
- O ledger é a fonte dos valores; classificação e projeções não criam saldos paralelos.
- IDs canônicos atuais são literais e estáveis: `wallet:<walletId>`, `reserve:<walletId>`, `safe:<safeId>` e IDs internos `income`, `expenses`, `opening-equity`, `balance-adjustment-equity`. Nome não é identidade; não se renomeiam IDs, fundem contas ou inferem conta pelo texto.
- Abertura é posição inicial, ajuste é conciliação/correção e ambos ficam fora de receita/despesa operacional. Transferências, reservas e fluxos de cofre movimentam saldos sem gerar resultado. Estorno é reconhecido na data de registro, mantendo original e vínculo intactos.

**Recomendação técnica**

Um evento de criação precisa transportar informação suficiente para round-trip integral do objeto local, inclusive detalhes relevantes, partidas ordenadas/identificáveis, referências de estorno, categoria/notas quando aplicáveis e datas necessárias. Validar atomicamente a operação completa e o balanceamento por moeda. Recebimento de partida antes da entidade necessária deve aguardar/repetir resolução, sem inventar conta nem descartar histórico. IDs desconhecidos permanecem referências opacas legíveis.

**Bloqueador**

O esquema resumido candidato não assegura representação fiel de todos os campos/variações locais. Moeda, ordenação/identidade de partidas, detalhes, multimoeda, proveniência e bootstrap de operações históricas sem outbox precisam de contrato antes do sync financeiro. Natureza formal de contas internas e eventual natureza/saldo por conta continuam pendentes no domínio; não devem ser inventadas pelo protocolo.

## 7. Classificação e alterações classificatórias

**Aprovado**

- Classificação é atributo da operação, separado de `entries`; valores definitivos: `TRABALHO` e `PESSOAL`. Campo ausente em operação histórica significa **Não classificada**, sem inferência por carteira, conta, estabelecimento, categoria, descrição ou banco.
- Classificação pode ser corrigida explicitamente e de forma rastreável sem editar o histórico financeiro. O evento conceitual `OPERATION_CLASSIFICATION_CHANGED` identifica operação, valor anterior (inclusive ausência), novo valor, motivo, data e dispositivo. Projeção local e outbox são atualizadas atomicamente.
- Alterações concorrentes da mesma classificação com mesma versão-base geram conflito explícito e preservam todos os eventos. Resolução é novo evento rastreável referenciando os conflitantes e a decisão do usuário.
- Reversão vinculada herda a classificação efetiva da operação original, inclusive correções aceitas. Compensação independente tem classificação própria. Transferências, reservas e cofres não recebem classificação de resultado.
- Classificação não altera valor, moeda, partidas, lados, saldos, IDs ou resultado financeiro por si só; Consolidado conta cada operação elegível uma vez.

**Recomendação técnica**

Reconstruir classificação atual do valor inicial presente (ou ausência) e aplicar ordenadamente todas as alterações aceitas e resoluções. Preservar a trilha append-only. Comparar a versão-base causal, não apenas timestamp; conflito nunca se resolve silenciosamente. Uma reversão deve consultar a projeção efetiva da original no momento da aplicação e continuar vinculada a ela, em vez de copiar um valor desatualizado independente.

**Bloqueador**

Schema/payload, representação da ausência e versões-base, ordenação causal, comportamento frente a eventos concorrentes e compatibilidade da projeção com IndexedDB schema 4 ainda precisam de decisão/contrato. Também está pendente se classificação já definida pode voltar posteriormente a Não classificada e o critério técnico exato de elegibilidade histórica dos relatórios. Isso bloqueia implementar a classificação sincronizada, não o contrato de ledger imutável.

## 8. Entidades mutáveis, versões e conflitos

**Aprovado**

- Escopo sincronizável inclui carteiras e planejamento. Entidades mutáveis usam controle otimista de versão; atualização baseada em versão desatualizada é rejeitada. Não usar `last-write-wins` para classificação, carteiras ou planejamento; relógio do dispositivo não é precedência única.
- Eventos independentes e entidades diferentes sincronizam sem conflito artificial. Dois eventos de criação financeira independentes são preservados; duplicatas não criam conflito.
- Conflito é explícito e preserva eventos/versões. Resolução é nova alteração/evento que referencia os conflitantes e registra escolha do usuário, data e dispositivo. Não se apaga versão rejeitada nem histórico financeiro.
- UX não interrompe uso geral: aviso discreto persistente, central mobile-first, linguagem simples, prévia, opção de resolver/deixar para depois e bloqueio limitado a ações dependentes de dado comprometido. Mudança concorrente durante resolução exige revalidação.

**Recomendação técnica**

Manter revisão monotônica por entidade e exigir a revisão-base ao alterar estado mutável. Edição/edição concorrentes da mesma entidade criam conflito; operações sobre entidades distintas prosseguem. Rejeição do servidor deve devolver estado/revisões suficientes para apresentar alternativas, sem aplicar automaticamente uma delas.

**Bloqueador**

O modelo de versão e os eventos de criação/alteração para carteira e cada entidade de planejamento não estão definidos. Também não estão definidos identidade/concorrência de categoria textual, política de criação simultânea e payload de resolução. O ciclo de vida de previsões, metas, cofres e orçamentos é individual e continua pendente; não presumir exclusão/arquivamento. Nome e identificação de carteira, exclusão versus edição e planejamentos têm UX conceitual registrada, não implementação nem formato de domínio completo.

## 9. Tombstones, revogação e retenção

**Aprovado**

- Operações e partidas nunca são excluídas fisicamente nem substituídas por tombstones. Correção permanece operação compensatória/reversão.
- Desativar carteira não a exclui; ID, histórico e referências continuam preservados. Entidades de planejamento precisam de política individual; não se presume exclusão.
- Uma exclusão lógica só quando autorizada para aquela entidade gera tombstone durável com entidade, versão, evento, data e dispositivo. Ausência no pull nunca significa exclusão. Tombstone integra sequência, outbox, push, ACK e pull e deve alcançar dispositivos autorizados, inclusive offline.
- Atualização antiga depois do tombstone não ressuscita automaticamente a entidade. Exclusões concorrentes são idempotentes; exclusão versus edição segue conflito explícito. Revogação registrada impede credenciais antigas de sincronizarem.
- Sem prova de que dispositivos relevantes observaram a exclusão ou foram revogados de forma que impeça retorno antigo, tombstone permanece. Não há prazo arbitrário de coleta.

**Recomendação técnica**

Tratar tombstone como evento/estado durável dentro da sequência normal e como barreira de versão para rejeitar dados anteriores. Dispositivo revogado, com identidade perdida ou que retorna após retenção deve iniciar recuperação/reconciliação autorizada e baixar estado atual antes de poder enviar estado restaurado. Não “reativar” credencial revogada. Tombstones só podem ser coletados após prova de observação por todos os dispositivos ainda autorizados, revogação efetiva dos demais, proteção contra restores antigos e garantia de que auditoria/recuperação/deduplicação não dependem deles.

**Bloqueador**

Não há ciclo de exclusão aprovado para a maioria das entidades, registro remoto de dispositivos, comprovante de cursores aplicados, política para eventos locais pendentes na revogação nem contrato de recuperação de backup/dispositivo antigo. Isso bloqueia exclusões lógicas específicas e coleta física; a sincronização não deve oferecer essas ações presumidamente. Retenção de eventos financeiros históricos permanece sem autorização de descarte.

## 10. Backup, restauração e compatibilidade local

**Aprovado**

- IndexedDB schema 4 e backup schema 4 com criptografia B.2.2 permanecem compatíveis e não são alterados por este contrato.
- Backups guardam IDs textuais de contas nas partidas, mas não identidade remota de usuário/dispositivo nem cursor global remoto. Classificação ausente no legado continua não classificada; não inferir nem reescrever operações/partidas/datas/valores.
- Restaurar snapshot antigo não pode reverter tombstones ou estado remoto posterior. Reenvio de histórico restaurado deve ser reconciliado explicitamente; não assumir que todo registro histórico já tem evento de outbox.

**Recomendação técnica**

Separar restauração local de reingresso na sincronização. Após restaurar, comparar identidade/estado com a conta remota e reconciliar antes de enviar eventos pendentes ou reconstruídos; nunca anexar uma sequência restaurada a uma identidade de dispositivo já usada sem prova de continuidade. Preservar a cópia original e apresentar conflitos/duplicidades para resolução explícita.

**Bloqueador**

Estratégia de bootstrap do legado sem outbox, tratamento de amostras/dados de demonstração, associação de backup a conta/dispositivo, política de identidade após restauração e prevenção de duplicação não estão fechados. Qualquer extensão futura local/remota deve provar compatibilidade schema 4/B.2.2, mas esta consolidação não escolhe migration nem formato.

## 11. Segurança e isolamento por usuário

**Aprovado**

- Conta é opcional; compartilhamento familiar não integra o escopo atual. Dados remotos são privados por usuário.
- Servidor valida autorização e propriedade do dispositivo/evento em toda operação. Credencial privilegiada de servidor não pode ser embutida no PWA. Revogação impede novas sincronizações com credenciais antigas.
- Falha de autenticação/rede mantém dados locais intactos.

**Recomendação técnica**

Aplicar autorização no servidor em todas as leituras/escritas, isolamento por usuário em cada registro e validação de vínculo usuário-dispositivo no backend. Usar princípio de privilégio mínimo; não sincronizar chaves/segredos de backup. Revisar quais campos de notas, categorias e identificadores de carteira são necessários antes de enviá-los.

**Bloqueador**

Provedor, mecanismo de autenticação/recuperação, associação de dados locais, política de privacidade por campo, proteção contra abuso e operação dentro do orçamento ainda não foram escolhidos. RLS aparece como requisito/proposta para opção Supabase, não como autorização para ativar Supabase nem como substituto de validação de servidor.

## 12. Critérios de aceitação arquitetural

Uma implementação futura só satisfaz este contrato se demonstrar, para o escopo autorizado, que:

1. O RIC continua utilizável localmente sem conta/rede e IndexedDB/ledger continuam fonte dos valores.
2. Escrita financeira local, sequência da identidade do dispositivo e outbox são atômicas; sequência nunca é reutilizada.
3. Nenhum ACK ocorre antes de persistência durável e nenhum ACK cumulativo atravessa lacuna.
4. Retry idêntico não duplica operação/partidas; identidade igual com payload diferente é rejeitada.
5. Pull não avança cursor antes de persistir duravelmente página e efeitos; interrupção recupera do último cursor confirmado.
6. ACK de push e cursor de pull mantêm semânticas independentes.
7. Eventos financeiros são íntegros, balanceados por moeda e preservam todos os campos, IDs, lados, valores e relações; eventos independentes não são descartados por relógio.
8. Classificação é atributo da operação, fora das partidas; legado pode permanecer não classificado; conflitos conservam toda a trilha e não mudam valores financeiros.
9. Atualização mutável baseada em versão antiga é rejeitada; resolução gera novo evento rastreável; conflito de uma entidade não paralisa ações não dependentes.
10. Tombstone autorizado impede ressurreição por dispositivo offline/restore antigo e só é coletado sob prova de retenção segura.
11. Isolamento por usuário e autorização de dispositivo são validados no servidor; revogado não volta por credencial antiga.
12. Backup schema 4, criptografia B.2.2 e histórico local permanecem legíveis e não são sobrescritos por sincronização.

Estes critérios são verificáveis, mas não substituem casos de teste nem autorizam executá-los nesta etapa documental.

## 13. Decisões bloqueadoras antes da implementação

Lista consolidada de decisões sem as quais não é seguro iniciar a implementação de sincronização remota integral:

1. **Provedor, autenticação, identidade e autorização:** decidir provedor (se houver), vínculo dos dados locais à conta, registro/recuperação/revogação de dispositivo e isolamento. Nenhuma infraestrutura está autorizada hoje.
2. **Contrato interoperável de eventos:** fechar envelope/payload versionado, IDs e idempotência, canonicalização, compatibilidade, limites e semântica exata de erros/rejeições.
3. **Representação fiel e bootstrap:** fechar round-trip de operações/partidas/detalhes/moedas/estornos/contas, operações legadas sem outbox e tratamento de dados de demonstração e IDs de conta desconhecidos.
4. **Replicação de estado mutável:** definir eventos/representação e revisões para carteiras e cada tipo de planejamento, identidade de categorias e criação concorrente.
5. **Restauração e recuperação:** decidir vínculo de backup antigo a usuário/dispositivo, como reconciliar eventos pendentes e como recuperar dispositivo offline longo sem envio cego.
6. **Privacidade dos campos:** decidir envio/retenção de notas, categorias, `wallet.identifier` e demais metadados pessoais/profissionais.

Estas pendências são reais e já constam nos documentos de arquitetura e mapeamento; este contrato não as resolve por recomendação unilateral. A semântica de sequência, ACK/pull, idempotência, conflitos, tombstones, imutabilidade financeira e classificação está suficientemente consolidada para orientar decisões seguintes, mas o planejamento **ainda não está fechado para implementação remota integral**. O próximo passo recomendado é uma etapa documental curta de fechamento dos seis bloqueadores, começando por provedor/identidade e escopo de dados; qualquer ativação de serviço ou infraestrutura exige autorização própria. Depois disso, a primeira implementação deve ser limitada ao contrato local atômico de identidade do dispositivo, sequência e outbox, somente após autorização específica e decisão de compatibilidade com IndexedDB schema 4.

## 14. Referências

- `AGENTS.md` e `README.md` — limites do produto, local-first, IndexedDB schema 4 e backup B.2.2.
- [RIC-ARQUITETURA-SINCRONIZACAO.md](RIC-ARQUITETURA-SINCRONIZACAO.md) — protocolo conceitual, conflitos, UX, tombstones, segurança e opções de API/infraestrutura.
- [RIC-MAPEAMENTO-LEDGER-SINCRONIZACAO.md](RIC-MAPEAMENTO-LEDGER-SINCRONIZACAO.md) — estruturas locais, gaps, mapeamento e ciclo de vida encontrado.
- [RIC-MODELO-IDENTIDADE-CONTAS.md](RIC-MODELO-IDENTIDADE-CONTAS.md) e [RIC-CONTRATO-CATALOGO-CONTAS.md](RIC-CONTRATO-CATALOGO-CONTAS.md) — identidades canônicas e compatibilidade de contas.
- [RIC-SEMANTICA-CONTABIL-SALDOS.md](RIC-SEMANTICA-CONTABIL-SALDOS.md) — semântica dos lançamentos, resultados, saldos e reservas.
- [RIC-CLASSIFICACAO-OPERACOES.md](RIC-CLASSIFICACAO-OPERACOES.md) — classificação, eventos de mudança, relatórios e decisões classificatórias.

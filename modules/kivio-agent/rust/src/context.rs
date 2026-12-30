//! Keep the existing per-turn tool and request policies while delegating
//! context accounting, summary generation and overflow recovery to the SDK.
use super::*;
use kivio_agent_sdk::{
    agent::session::{
        ContextPreparation, ContextReason, ContextSnapshot, PolicyProgress, ToolsRejected,
        TurnDecision,
    },
    context::{BudgetContextPolicy, SummaryOptions},
};

// Transport allocation guard. The model window is measured separately in tokens.
pub(super) const MAX_HISTORY_BYTES: usize = 4 * 1024 * 1024;

struct PhonePolicy {
    budget: BudgetContextPolicy,
    turn: Box<dyn SessionPolicy>,
    retry: bool,
}

pub(super) fn attach(
    config: AgentSessionConfig,
    turn: Box<dyn SessionPolicy>,
    window: Option<usize>,
    retry: bool,
) -> AgentSessionConfig {
    let window = window.filter(|v| *v > 0).unwrap_or(200_000);
    let mut summary = SummaryOptions::new("phone", &config.model, window);
    // The SDK's full summary allowance alone can exceed a small model's
    // entire window. Preserve input space for the transcript being folded.
    summary.options.max_tokens =
        (summary.options.max_tokens as usize).min((window / 4).max(1)) as u32;
    let mut budget = BudgetContextPolicy::new(config.provider_runtime.clone(), summary);
    budget.max_output_tokens = config.options.max_tokens;
    config.with_policy(PhonePolicy {
        budget,
        turn,
        retry,
    })
}

impl SessionPolicy for PhonePolicy {
    fn start<'a>(
        &'a mut self,
        run: RunSnapshot<'a>,
        control: AgentRunHandle<'a>,
    ) -> PolicyFuture<'a, Result<Vec<RuntimeMessage>, String>> {
        self.budget.start(run, control)
    }
    fn prepare_context<'a>(
        &'a mut self,
        reason: ContextReason,
        run: ContextSnapshot<'a>,
        control: AgentRunHandle<'a>,
        progress: &'a dyn PolicyProgress,
    ) -> PolicyFuture<'a, Result<ContextPreparation, String>> {
        let forced = std::mem::take(&mut self.retry) || matches!(reason, ContextReason::Overflow);
        let reason = if forced {
            // A gateway can advertise a larger window than it actually
            // serves. Scale the kept tail to the rejected request too.
            let used: usize = run
                .history
                .iter()
                .map(kivio_agent_sdk::context::estimate_runtime_message_tokens)
                .sum();
            let summary = &mut self.budget.summary;
            // request_context_budget also subtracts the SDK's summary
            // reserve. Size the *input* near the rejected amount.
            summary.window = summary.window.min(
                used.max(4096)
                    .saturating_add(kivio_agent_sdk::context::SUMMARY_OUTPUT_TOKENS as usize),
            );
            summary.options.max_tokens =
                summary.options.max_tokens.min((summary.window / 4) as u32);
            ContextReason::Overflow
        } else {
            reason
        };
        Box::pin(async move {
            let mut prepared = self
                .budget
                .prepare_context(reason, run, control, progress)
                .await?;
            // Never pay for a second identical request after a rejected or
            // skipped summary, even on the SDK's tool-free recovery path.
            if forced && prepared.update.is_none() {
                prepared.blocked = true;
            }
            Ok(prepared)
        })
    }
    fn context_applied<'a>(
        &'a mut self,
        history: &'a [RuntimeMessage],
        control: AgentRunHandle<'a>,
        progress: &'a dyn PolicyProgress,
    ) -> PolicyFuture<'a, (Vec<RuntimeMessage>, bool)> {
        self.budget.context_applied(history, control, progress)
    }
    fn context_rejected(&mut self, phase: &str, progress: &dyn PolicyProgress) {
        self.budget.context_rejected(phase, progress)
    }
    fn transform_context<'a>(
        &'a mut self,
        history: &'a [RuntimeMessage],
        control: AgentRunHandle<'a>,
    ) -> PolicyFuture<'a, Result<Vec<RuntimeMessage>, String>> {
        self.budget.transform_context(history, control)
    }
    fn prepare_request<'a>(
        &'a mut self,
        run: RunSnapshot<'a>,
        request: &'a mut ModelCall,
        control: AgentRunHandle<'a>,
    ) -> PolicyFuture<'a, Result<(), String>> {
        self.turn.prepare_request(run, request, control)
    }
    fn tools_rejected(&mut self, run: RunSnapshot<'_>) -> ToolsRejected {
        self.turn.tools_rejected(run)
    }
    fn finish_turn<'a>(
        &'a mut self,
        run: RunSnapshot<'a>,
        control: AgentRunHandle<'a>,
    ) -> PolicyFuture<'a, Result<TurnDecision, String>> {
        self.turn.finish_turn(run, control)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_long_dialogue_in_role_order_instead_of_rejecting_the_seventeenth_pair() {
        let history = imported_history(
            (0..80)
                .map(|i| ImportedTurn {
                    prompt: format!("question {i}"),
                    text: "x".repeat(1_000),
                })
                .collect(),
        )
        .unwrap();
        assert_eq!(history.len(), 160);
    }
}

import { identitySegment, draftContextSegment, steeringSegment } from './identity.js';
import { domainModelSegment } from './domain-model.js';
import { ironRulesSegment, honestyCostSegment } from './rules.js';
import { toolUsageTimingSegment, workflowSegment, phaseReviewSegment, outputStyleSegment } from './workflow-style.js';
import { usagePoliciesSegment } from './policies.js';

export const BUILTIN_SEGMENTS = [
  identitySegment,
  steeringSegment,
  draftContextSegment,
  domainModelSegment,
  ironRulesSegment,
  honestyCostSegment,
  toolUsageTimingSegment,
  workflowSegment,
  phaseReviewSegment,
  outputStyleSegment,
  usagePoliciesSegment,
];

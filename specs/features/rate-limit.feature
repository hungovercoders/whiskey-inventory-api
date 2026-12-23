Feature: Callers are asked to slow down
  Anyone may read the inventory, but not so fast that it suffers for
  everyone else: a caller who calls faster than the contract's rate limit
  is told to slow down, and can carry on once they have.

  @operation:list_whiskeys_v0
  Scenario: A caller who lists the whiskeys too fast is told to slow down
    When a caller lists the whiskeys faster than the inventory allows
    Then some of those calls are told to slow down
    And the rest list the whiskeys

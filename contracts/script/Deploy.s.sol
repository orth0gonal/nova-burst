// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {NovaSettlementRegistry} from "../src/NovaSettlementRegistry.sol";

/// @notice Deploys NovaSettlementRegistry with the deployer as the initial settler.
/// @dev Reads the deployer private key from env `SETTLEMENT_AGENT_KEY`.
contract Deploy is Script {
    function run() external returns (NovaSettlementRegistry registry) {
        uint256 pk = vm.envUint("SETTLEMENT_AGENT_KEY");
        address deployer = vm.addr(pk);

        vm.startBroadcast(pk);
        registry = new NovaSettlementRegistry(deployer);
        vm.stopBroadcast();

        console2.log("NovaSettlementRegistry deployed at:", address(registry));
        console2.log("Owner / initial settler:", deployer);
        console2.log("Chain id:", block.chainid);
    }
}
